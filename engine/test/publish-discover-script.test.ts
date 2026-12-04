import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FakeUploadPost, forbidNetwork } from './fake-upload-post.js';

/**
 * scripts/publish-discover.ts, against the stand-in Upload-Post only: a look writes nothing anywhere, only
 * --record stores what was seen, it never does more than one GET, and without a key it refuses before
 * sending anything. Each run has its own projects and channels folders.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-discover-script-'));
const projects = path.join(root, 'projects');
const channelsDir = path.join(root, 'channels');
const tempRoot = path.join(root, 'looks');
fs.mkdirSync(tempRoot, { recursive: true });
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CHANNELS = channelsDir;
process.env.YAPPED_EDITING = path.join(root, 'editing');

fs.mkdirSync(channelsDir, { recursive: true });
const channel = (id: string, body: object) => fs.writeFileSync(path.join(channelsDir, `${id}.json`), JSON.stringify(body, null, 2));
channel('cooking', { name: 'Cooking', posting: { profile: 'up-cooking', platforms: ['tiktok', 'youtube'], times: ['12:00'], tiktokPrivacy: '' } });
channel('orphan', { name: 'Orphan', posting: { platforms: ['tiktok'], times: [], tiktokPrivacy: '' } });

const { main } = await import('../scripts/publish-discover.js');
const { publishing } = await import('../src/publish/service.js');
forbidNetwork();

function stand() {
  const fake = new FakeUploadPost();
  fake.users = [
    { username: 'up-cooking', social_accounts: { tiktok: { id: 'tt-1', username: 'cookingshow' }, youtube: '' } },
    { username: 'up-spare', social_accounts: {} },
  ];
  return fake;
}

const files = (dir: string): string[] =>
  fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name))).sort() : [];

test('without a key it refuses, sends nothing and writes nothing', async () => {
  const fake = stand();
  const lines: string[] = [];
  const code = await main([], { doFetch: fake.fetch, apiKey: undefined, log: (l) => lines.push(l), tempRoot });
  assert.equal(code, 2);
  assert.equal(fake.sent.length, 0);
  assert.match(lines.join('\n'), /Refusing/);
  assert.deepEqual(files(projects), []);
});

test('a look reports every profile and what is not set up, sends one GET, and writes nothing to the records', async () => {
  const fake = stand();
  const lines: string[] = [];
  const code = await main([], { doFetch: fake.fetch, apiKey: 'secret-test-key', log: (l) => lines.push(l), tempRoot });
  const text = lines.join('\n');
  assert.equal(code, 0, text);
  assert.equal(fake.sent.length, 1);
  assert.equal(fake.sent[0]!.method, 'GET');
  assert.ok(fake.sent[0]!.url.endsWith('/api/uploadposts/users'));
  assert.equal(fake.sent[0]!.headers.Authorization, 'Apikey secret-test-key');
  assert.ok(!text.includes('secret-test-key'), 'the key is never printed');

  assert.match(text, /up-cooking/);
  assert.match(text, /tiktok: @cookingshow, connected/);
  assert.match(text, /up-spare {2}\(no destination here uses it\)/);
  assert.match(text, /cooking\.youtube: Upload-Post has the profile up-cooking, but no youtube account/);
  assert.match(text, /orphan\.tiktok: no Upload-Post profile is named/);
  assert.match(text, /would be: connected/);
  assert.match(text, /Looked only/);

  // The real records were never opened, so not even the channels were brought in.
  assert.deepEqual(files(path.join(projects, '_publishing')), []);
});

test('--json gives the whole report, unrecorded', async () => {
  const fake = stand();
  const lines: string[] = [];
  assert.equal(await main(['--json'], { doFetch: fake.fetch, apiKey: 'k', log: (l) => lines.push(l), tempRoot }), 0);
  const report = JSON.parse(lines.join('\n'));
  assert.equal(report.recorded, false);
  assert.deepEqual(report.unclaimed, ['up-spare']);
});

test('an unknown argument is refused before anything is sent', async () => {
  const fake = stand();
  assert.equal(await main(['--post'], { doFetch: fake.fetch, apiKey: 'k', log: () => undefined, tempRoot }), 2);
  assert.equal(fake.sent.length, 0);
});

test('a refused key is reported and exits non-zero', async () => {
  const lines: string[] = [];
  const refusing = (async () => new Response('{}', { status: 401 })) as typeof fetch;
  assert.equal(await main([], { doFetch: refusing, apiKey: 'k', log: (l) => lines.push(l), tempRoot }), 1);
  assert.match(lines.join('\n'), /refused the API key/);
});

test('only --record stores what was seen, the way the route does, and still only reads at the provider', async () => {
  const fake = stand();
  const lines: string[] = [];
  const code = await main(['--record'], { doFetch: fake.fetch, apiKey: 'k', log: (l) => lines.push(l), tempRoot });
  assert.equal(code, 0, lines.join('\n'));
  assert.ok(fake.sent.every((s) => s.method === 'GET' && s.url.endsWith('/api/uploadposts/users')));
  assert.equal(fake.jobs.length, 0);
  const pub = await publishing();
  const tiktok = (await pub.profiles.destination('cooking.tiktok'))!;
  assert.equal(tiktok.health.state, 'connected');
  assert.equal(tiktok.health.source, 'discovery');
  assert.equal(tiktok.accountId, 'tt-1');
  assert.notEqual((await pub.profiles.destination('cooking.youtube'))!.health.state, 'connected');
  assert.match(lines.join('\n'), /Recorded in/);
});
