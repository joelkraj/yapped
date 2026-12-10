import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { FakeUploadPost, forbidNetwork } from './fake-upload-post.js';

/**
 * Autopilot's kinds, set from the Publish screen (POST /api/publishing/autopilot-kinds) and kept in the
 * channel's file (channels/<id>.json autopost.kinds), the keeper's line, the account check Joel runs being
 * kept as the keeper's say-so, and autopilot waiting on the keeper's account check. Through the routes on a
 * server listening on port 0, with a stand-in Upload-Post. Nothing leaves the machine.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-autokinds-route-'));
const projects = path.join(root, 'projects');
const channelsDir = path.join(root, 'channels');
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CHANNELS = channelsDir;
process.env.YAPPED_EDITING = path.join(root, 'editing');
for (const key of ['UPLOAD_POST_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'YAPPED_PUBLISH_KEEPER']) delete process.env[key];

fs.mkdirSync(channelsDir, { recursive: true });
const channelFile = (id: string) => path.join(channelsDir, `${id}.json`);
const channel = (id: string, body: object) => fs.writeFileSync(channelFile(id), JSON.stringify(body, null, 2));
channel('games', { name: 'Games', autopost: { on: true, perDay: 4 }, posting: { profile: 'up-games', platforms: ['youtube'], times: ['09:00', '13:00', '17:00', '21:00'], tiktokPrivacy: '' } });
channel('quiet', { name: 'Quiet', autopost: { on: false, perDay: 2, kinds: ['moment'] }, posting: { profile: 'up-quiet', platforms: ['youtube'], times: ['18:00'], tiktokPrivacy: '' } });

const SHORTS = [
  { id: 'whole-game', candidate: 'whole-game', title: 'The game', rank: 1, score: 0, why: '', rendered: true, whole: true },
  { id: 'meh', candidate: 'meh', title: 'Below the bar', rank: 2, score: 2, why: '', rendered: true, belowBar: true },
  { id: 'great', candidate: 'great', title: 'A great one', rank: 3, score: 9, why: '', rendered: true },
];
{
  const dir = path.join(projects, 'sess-games');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ channel: 'games' }));
  fs.writeFileSync(path.join(dir, 'produce.json'), JSON.stringify({ status: 'done', channel: 'games', shorts: SHORTS }));
  for (const short of SHORTS) {
    fs.mkdirSync(path.join(dir, 'edits', short.id), { recursive: true });
    fs.writeFileSync(path.join(dir, 'edits', `${short.id}.json`), JSON.stringify({ id: short.id, title: short.title, cuts: [{ startSec: 0, endSec: 30 }], captions: [] }));
    fs.writeFileSync(path.join(dir, 'edits', short.id, 'speaker.mp4'), `video ${short.id}`);
  }
}

const fake = new FakeUploadPost();
fake.users = [{ username: 'up-games', social_accounts: { youtube: { id: 'yt-1', username: 'GamesYT' } } }];

const { handlePublishing } = await import('../src/publish/routes.js');
const { publishing } = await import('../src/publish/service.js');
const { autopost } = await import('../src/autopilot.js');
const { keeperFile, keeperState, readKeeper } = await import('../src/publish/keeper.js');
const { listChannels } = await import('../src/channels.js');
forbidNetwork();

const guard = { token: 'tok', tooMany: () => false } as unknown as Parameters<typeof handlePublishing>[3];
const deps = { doFetch: fake.fetch, apiKey: () => 'test-key', now: Date.now };
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  handlePublishing(req, res, url, guard, deps)
    .then((answered) => {
      if (!answered) res.writeHead(404).end();
    })
    .catch((err: Error & { status?: number }) => {
      res.writeHead(err.status ?? 500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    });
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

function call<T>(route: string, body?: unknown): Promise<{ status: number; body: T }> {
  return new Promise((resolve, reject) => {
    const req = http.request(`${base}/api/publishing/${route}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(text || '{}') as T }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

type Kinds = { id: string; on: boolean; perDay: number; kinds: string[] };
const profileOf = async (show: string) => (await (await publishing()).profiles.list()).find((p) => p.channels.includes(show))!;

test("a channel on autopilot that names no kinds covers the game kept whole and great moments; one that names them keeps them", async () => {
  const got = (await call<{ profiles: Kinds[]; keeper: { state: string; line: string } }>('autopilot-kinds')).body;
  assert.deepEqual(got.profiles.find((p) => p.id === 'games'), { id: 'games', on: true, perDay: 4, kinds: ['whole-game', 'moment'] });
  assert.deepEqual(got.profiles.find((p) => p.id === 'quiet')?.kinds, ['moment']);
  assert.equal(got.keeper.state, 'no-key', 'the route reads the key from the environment, which has none here');
});

test('the route saves whole games and moments into the channel file and leaves autopilot as it was', async () => {
  const saved = await call<Kinds>('autopilot-kinds', { profileId: 'quiet', kinds: ['moment', 'whole-game'] });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body, { id: 'quiet', on: false, perDay: 2, kinds: ['whole-game', 'moment'] });
  const file = JSON.parse(fs.readFileSync(channelFile('quiet'), 'utf8')) as { autopost: { on: boolean; kinds: string[] }; posting: { profile: string } };
  assert.deepEqual(file.autopost.kinds, ['whole-game', 'moment']);
  assert.equal(file.autopost.on, false, 'never switched on');
  assert.equal(file.posting.profile, 'up-quiet', 'nothing else in the file changed');
  // And it survives the next sync of the channels into profiles.
  assert.deepEqual((await profileOf('quiet')).policy.autopilot, { on: false, perDay: 2, kinds: ['whole-game', 'moment'] });

  const games = await call<Kinds>('autopilot-kinds', { profileId: 'games', kinds: ['moment'] });
  assert.deepEqual(games.body, { id: 'games', on: true, perDay: 4, kinds: ['moment'] });
  assert.equal((await profileOf('games')).policy.autopilot.on, true);
  await call('autopilot-kinds', { profileId: 'games', kinds: ['whole-game', 'moment'] });
});

test('main with no channel file gets one holding just the kinds, so its settings still come from .env', async () => {
  const saved = await call<Kinds>('autopilot-kinds', { profileId: 'main', kinds: ['whole-game'] });
  assert.equal(saved.status, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(channelFile('main'), 'utf8')), { autopost: { kinds: ['whole-game'] } });
  const main = (await listChannels()).find((c) => c.id === 'main')!;
  assert.equal(main.autopost?.on, false);
  assert.deepEqual(saved.body.kinds, ['whole-game']);
  fs.rmSync(channelFile('main'));
});

test('a hand-made profile keeps its kinds in its own policy', async () => {
  const pub = await publishing();
  await pub.profiles.save({ id: 'hand', name: 'By hand' });
  const saved = await call<Kinds>('autopilot-kinds', { profileId: 'hand', kinds: ['whole-game', 'moment'] });
  assert.deepEqual(saved.body, { id: 'hand', on: false, perDay: 3, kinds: ['whole-game', 'moment'] });
  assert.deepEqual((await pub.profiles.get('hand'))!.policy.autopilot.kinds, ['whole-game', 'moment']);
});

test('an episode, anything else, a list that is not one, or a profile that does not exist is refused', async () => {
  const episode = await call<{ error: string }>('autopilot-kinds', { profileId: 'games', kinds: ['episode'] });
  assert.equal(episode.status, 400);
  assert.match(episode.body.error, /Full episodes always wait for you/);
  assert.equal((await call('autopilot-kinds', { profileId: 'games', kinds: ['card'] })).status, 400);
  assert.equal((await call('autopilot-kinds', { profileId: 'games', kinds: 'moment' })).status, 400);
  assert.equal((await call('autopilot-kinds', { profileId: 'nobody', kinds: ['moment'] })).status, 404);
  assert.deepEqual((await profileOf('games')).policy.autopilot.kinds, ['whole-game', 'moment'], 'unchanged');
});

test("Joel's recorded account check is kept as the keeper's; a look-only one is not", async () => {
  process.env.UPLOAD_POST_API_KEY = 'test-key';
  try {
    const look = await call<{ ok: boolean }>('discover', { record: false });
    assert.equal(look.body.ok, true);
    assert.equal(fs.existsSync(keeperFile(path.join(projects, '_publishing'))), false);
    assert.equal(keeperState(), 'unchecked');
    const recorded = await call<{ ok: boolean }>('discover', { record: true });
    assert.equal(recorded.body.ok, true);
    assert.equal(keeperState(), 'on');
    assert.equal(readKeeper()?.check?.by, 'account-check');
    assert.equal(readKeeper()?.check?.connected, 1);
    const line = (await call<{ state: string; line: string }>('keeper')).body;
    assert.equal(line.state, 'on');
    assert.match(line.line, /sends approved and autopilot posts at their times without this tab/);
  } finally {
    delete process.env.UPLOAD_POST_API_KEY;
    fs.rmSync(keeperFile(path.join(projects, '_publishing')), { force: true });
  }
});

const production = { status: 'done', step: '', channel: 'games', startedAt: new Date().toISOString(), shorts: SHORTS, spend: { usd: 0, calls: 0, unpriced: 0 } } as never;

test('autopilot posts nothing while the account check fails, and says why', async () => {
  process.env.UPLOAD_POST_API_KEY = 'test-key';
  try {
    const said: string[] = [];
    const sent = await autopost('sess-games', production, (l) => said.push(l), { accountCheck: async () => ({ ok: false, why: 'the account check failed: Upload-Post refused the API key' }) });
    assert.deepEqual(sent, []);
    assert.ok(said.some((l) => /Autopilot posts nothing for now: the account check failed: Upload-Post refused the API key/.test(l)), said.join('\n'));
    assert.deepEqual((await (await publishing()).outbox.list()).items, []);
  } finally {
    delete process.env.UPLOAD_POST_API_KEY;
  }
});

test('with the default kinds autopilot takes the game and the great moment, never the one below the bar', async () => {
  const said: string[] = [];
  await autopost('sess-games', production, (l) => said.push(l));
  // No key: each taken Short reaches approve and stops there, so nothing is sent anywhere.
  const tried = said.map((line) => line.match(/could not post (\S+):/)?.[1]).filter(Boolean);
  assert.deepEqual(tried, ['whole-game', 'great']);
  assert.ok(!said.some((l) => /\bmeh\b/.test(l)), said.join('\n'));
});
