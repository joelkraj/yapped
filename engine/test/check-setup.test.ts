import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

/**
 * The setup check (scripts/check-setup.ts): what is configured, said without a single value, with no
 * network call and nothing written, and what would cost money listed rather than run.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-setup-'));
const { checkSetup, describe } = await import('../scripts/check-setup.js');
type Deps = Parameters<typeof checkSetup>[0];

const SECRET = 'sk-this-must-never-be-printed-123';

function stand(env: Record<string, string>, extra: Partial<Deps> = {}) {
  const ran: string[] = [];
  const ports: number[] = [];
  const home = '/home/joel';
  const hub = path.join(home, '.cache', 'huggingface', 'hub');
  const files = new Set([path.join(hub, 'models--Systran--faster-whisper-medium', 'snapshots', 'abc', 'model.bin')]);
  const deps: Deps = {
    env: (key) => env[key],
    run: async (bin, args) => {
      ran.push([bin, ...args].join(' '));
      if (bin === 'ffmpeg') return 'ffmpeg version 8.0.1 Copyright\n';
      return '{"ok": true}\n';
    },
    reachable: async (port) => {
      ports.push(port);
      return true;
    },
    exists: (file) => files.has(file),
    listDir: (dir) => {
      if (dir === path.join(hub, 'models--Systran--faster-whisper-medium', 'snapshots')) return ['abc'];
      throw new Error('no such folder');
    },
    freeBytes: async () => 500 * 1024 ** 3,
    home,
    projects: '/projects',
    repoRoot: '/repo',
    ...extra,
  };
  return { deps, ran, ports };
}

test('it says which keys are set and never what they are', async () => {
  const { deps } = stand({ ANTHROPIC_API_KEY: SECRET, GEMINI_API_KEY: SECRET, ELEVENLABS_API_KEY: SECRET, UPLOAD_POST_API_KEY: SECRET, FAL_KEY: SECRET });
  const report = await checkSetup(deps);
  const words = describe(report).join('\n');
  assert.ok(!words.includes(SECRET) && !JSON.stringify(report).includes(SECRET), 'a key value was printed');
  const line = (label: string) => report.lines.find((l) => l.label === label)!;
  assert.equal(line('Model keys').state, 'ok');
  assert.equal(line('Gemini realtime').state, 'ok');
  assert.equal(line('Chain voice (ElevenLabs)').state, 'ok');
  assert.match(line('Chain voice (ElevenLabs)').detail, /ELEVENLABS_VOICE not set \(the default, Andrew\)/);
  assert.match(line('Upload-Post').fix!, /publish-discover/);
});

test('it only runs local programs, and reaches OBS only when its control is on', async () => {
  const off = stand({});
  await checkSetup(off.deps);
  assert.deepEqual(off.ran, ['ffmpeg -version', `python ${path.join('/repo', 'engine', 'scripts', 'whisper-words.py')} --check`]);
  assert.deepEqual(off.ports, []);

  const on = stand({ YAPPED_OBS: 'on', OBS_WEBSOCKET_PORT: '4460', OBS_WEBSOCKET_PASSWORD: SECRET });
  const report = await checkSetup(on.deps);
  assert.deepEqual(on.ports, [4460]);
  assert.equal(report.lines.find((l) => l.label === 'OBS control')!.state, 'ok');
});

test('missing pieces are said with their fix, and the Whisper models are looked for in the cache, never fetched', async () => {
  const { deps } = stand({}, { run: async () => Promise.reject(new Error('not found')) });
  const report = await checkSetup(deps);
  const line = (label: string) => report.lines.find((l) => l.label === label)!;
  assert.equal(line('ffmpeg').state, 'missing');
  assert.equal(line('faster-whisper').state, 'missing');
  assert.match(line('faster-whisper').fix!, /YAPPED_STT=local/);
  const models = line('Whisper models');
  assert.equal(models.state, 'warn');
  assert.match(models.detail, /Not on this computer yet: small\.en\. Present: medium/);
});

test('everything that costs money is listed with its cost and step, not run', async () => {
  const { deps, ran } = stand({});
  const report = await checkSetup(deps);
  assert.deepEqual(report.wouldSpend.map((w) => w.step), [10, 11, 12, 13, 14, 15]);
  assert.ok(report.wouldSpend.every((w) => /\$/.test(w.cost)));
  assert.ok(report.wouldSpend.every((w) => !w.ready));
  assert.equal(ran.length, 2);
  const words = describe(report);
  assert.ok(words.some((l) => l.startsWith('Would spend money, not run')));
  // The budget lines come from this computer's own records (empty here).
  assert.ok(report.lines.some((l) => l.label === 'Budget: Live voice' && l.state === 'ok'));
});
