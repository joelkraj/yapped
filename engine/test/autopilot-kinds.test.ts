import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { forbidNetwork } from './fake-upload-post.js';

/**
 * Autopilot end to end, through approve (2026-12-07 review of the game-first policy): a show's autopilot
 * takes only the kinds its publishing profile covers. A profile that covers moments only (the default, and
 * every profile made from a channel) leaves a whole game and its parts for the creator: nothing of them is
 * sent to be held as "does not cover whole-game cuts", and part 2 is not taken behind a part 1 that was not.
 * A profile that covers whole games takes the game first and its parts in order. No key is set, so nothing
 * is sent anywhere: a covered Short reaches approve and stops at the missing key.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-autokinds-'));
const projects = path.join(root, 'projects');
const channelsDir = path.join(root, 'channels');
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CHANNELS = channelsDir;
process.env.YAPPED_EDITING = path.join(root, 'editing');
for (const key of ['UPLOAD_POST_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'FAL_KEY', 'ELEVENLABS_API_KEY', 'XAI_API_KEY']) delete process.env[key];

fs.mkdirSync(channelsDir, { recursive: true });
const channel = (id: string, body: object) => fs.writeFileSync(path.join(channelsDir, `${id}.json`), JSON.stringify(body, null, 2));
channel('main', { name: 'Main', autopost: { on: true, perDay: 9 }, posting: { profile: 'up-main', platforms: ['youtube'], times: ['17:00'], tiktokPrivacy: '' } });
channel('games', { name: 'Games', autopost: { on: true, perDay: 9 }, posting: { profile: 'up-games', platforms: ['youtube'], times: ['18:00'], tiktokPrivacy: '' } });

const SHORTS = [
  { id: 'whole-game-p1', candidate: 'whole-game-p1', title: 'Part one', rank: 1, score: 0, why: '', rendered: true, whole: true, part: 1, parts: 2 },
  { id: 'whole-game-p2', candidate: 'whole-game-p2', title: 'Part two', rank: 2, score: 0, why: '', rendered: true, whole: true, part: 2, parts: 2 },
  { id: 'great', candidate: 'great', title: 'A great one', rank: 3, score: 9, why: '', rendered: true },
];

function session(id: string, show: string) {
  const dir = path.join(projects, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ channel: show }));
  fs.writeFileSync(path.join(dir, 'produce.json'), JSON.stringify({ status: 'done', channel: show, shorts: SHORTS }));
  for (const short of SHORTS) {
    fs.mkdirSync(path.join(dir, 'edits', short.id), { recursive: true });
    fs.writeFileSync(path.join(dir, 'edits', `${short.id}.json`), JSON.stringify({ id: short.id, title: short.title, cuts: [{ startSec: 0, endSec: 30 }], captions: [] }));
    fs.writeFileSync(path.join(dir, 'edits', short.id, 'speaker.mp4'), `video ${id}/${short.id}`);
  }
}
session('sess-main', 'main');
session('sess-games', 'games');

const { autopost } = await import('../src/autopilot.js');
const { publishing } = await import('../src/publish/service.js');
forbidNetwork();

const production = (show: string) => ({ status: 'done', step: '', channel: show, startedAt: new Date().toISOString(), shorts: SHORTS, spend: { usd: 0, calls: 0, unpriced: 0 } }) as never;
const itemsFor = async (key: string) => (await (await publishing()).outbox.list()).items.filter((i) => i.plan.key === key);

test("a profile whose autopilot covers moments only: the game is left for the creator, never sent to be held", async () => {
  const pub = await publishing();
  const profile = (await pub.profiles.list()).find((p) => p.channels.includes('main'))!;
  assert.deepEqual(profile.policy.autopilot.kinds, ['moment'], 'a profile made from a channel covers moments only');
  const said: string[] = [];
  await autopost('sess-main', production('main'), (line) => said.push(line));
  // Nothing of the game went to the outbox: no "does not cover whole-game cuts" hold, no part 2 behind it.
  assert.deepEqual(await itemsFor('sess-main/whole-game-p1'), []);
  assert.deepEqual(await itemsFor('sess-main/whole-game-p2'), []);
  assert.ok(said.some((line) => /leaves 2 Shorts for you to post: this show's autopilot covers moment, not whole-game/.test(line)), said.join('\n'));
  // The great moment, which it covers, reached approve (and stopped at the missing key: nothing is sent).
  assert.ok(said.some((line) => /could not post great: .*UPLOAD_POST_API_KEY/.test(line)), said.join('\n'));
  assert.ok(!said.some((line) => /whole-game-p\d/.test(line) && /could not post/.test(line)), said.join('\n'));
});

test('a profile whose autopilot covers whole games takes the game first and its parts in order', async () => {
  const pub = await publishing();
  const profile = (await pub.profiles.list()).find((p) => p.channels.includes('games'))!;
  await pub.profiles.save({ ...profile, policy: { ...profile.policy, autopilot: { ...profile.policy.autopilot, kinds: ['moment', 'whole-game'] } } });
  const said: string[] = [];
  await autopost('sess-games', production('games'), (line) => said.push(line));
  const tried = said.map((line) => line.match(/could not post (\S+):/)?.[1]).filter(Boolean);
  assert.deepEqual(tried, ['whole-game-p1', 'whole-game-p2', 'great']);
  assert.ok(!said.some((line) => /leaves/.test(line)));
});
