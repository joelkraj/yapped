import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FakeUploadPost, forbidNetwork } from './fake-upload-post.js';

/**
 * What the review of the publishing rework found, held to:
 * - a Short whose own stretch of the camera shows the "camera off" card is never sent by a rule, even when
 *   the session has no episode warning (the camera was on at other times, or the episode step stopped early);
 * - sending to one profile leaves another profile's hold alone;
 * - the one-tap Post records editorial approval only once it authorized something;
 * - notes about the same account say the profile's name and the platform in plain words.
 * Upload-Post is the stand-in: nothing leaves the machine.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-holds-'));
const projects = path.join(root, 'projects');
const channelsDir = path.join(root, 'channels');
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CHANNELS = channelsDir;
process.env.YAPPED_EDITING = path.join(root, 'editing');
for (const key of ['UPLOAD_POST_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'FAL_KEY', 'ELEVENLABS_API_KEY', 'XAI_API_KEY']) delete process.env[key];

fs.mkdirSync(channelsDir, { recursive: true });
const channel = (id: string, body: object) => fs.writeFileSync(path.join(channelsDir, `${id}.json`), JSON.stringify(body, null, 2));
channel('main', { name: 'Main', autopost: { on: true, perDay: 9 }, posting: { profile: 'up-main', platforms: ['youtube'], times: ['17:00'], tiktokPrivacy: '' } });
channel('gaming', { name: 'Gaming', posting: { profile: 'up-gaming', platforms: ['youtube'], times: ['09:00'], tiktokPrivacy: '' } });
channel('twin', { name: 'Twin', posting: { profile: 'up-main', platforms: ['youtube'], times: ['13:00'], tiktokPrivacy: '' } });

function session(id: string, show: string, edits: Record<string, { startSec: number; endSec: number }[]>) {
  const dir = path.join(projects, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ channel: show }));
  // No episode in produce.json: the episode step stopped before it looked at the camera.
  fs.writeFileSync(path.join(dir, 'produce.json'), JSON.stringify({ status: 'done', shorts: Object.keys(edits).map((e, i) => ({ id: e, rank: i + 1, score: 9 - i })) }));
  for (const [edit, cuts] of Object.entries(edits)) {
    fs.mkdirSync(path.join(dir, 'edits', edit), { recursive: true });
    fs.writeFileSync(path.join(dir, 'edits', `${edit}.json`), JSON.stringify({ id: edit, title: `${id} ${edit}`, cuts, captions: [] }));
    fs.writeFileSync(path.join(dir, 'edits', edit, 'speaker.mp4'), `video ${id}/${edit}`);
  }
  return dir;
}

// A camera that shows a still grey card for 20 s, then a moving picture for 20 s.
const cam = session('sess-cam', 'main', { off: [{ startSec: 1, endSec: 9 }, { startSec: 10, endSec: 18 }], on: [{ startSec: 22, endSec: 38 }] });
fs.mkdirSync(path.join(cam, 'tracks'), { recursive: true });
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x505050:s=160x120:r=10:d=20', '-f', 'lavfi', '-i', 'testsrc2=s=160x120:r=10:d=20', '-filter_complex', '[0][1]concat=n=2:v=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(cam, 'tracks', 'creator-cam.mp4')]);
fs.writeFileSync(path.join(cam, 'timeline.json'), JSON.stringify({ version: 1, sessionId: 'sess-cam', createdAt: '2026-12-01T00:00:00Z', durationSec: 40, tracks: [{ id: 'creator-cam', kind: 'video', file: 'tracks/creator-cam.mp4', offsetSec: 0, durationSec: 40 }] }));
session('sess-g', 'gaming', { g1: [] });
session('sess-m', 'main', { m1: [], m2: [] });

const fake = new FakeUploadPost();
fake.users = [
  { username: 'up-main', social_accounts: { youtube: { id: 'yt-main', username: 'MainYT' } } },
  { username: 'up-gaming', social_accounts: { youtube: { id: 'yt-gaming', username: 'GamingYT' } } },
];

const { approve } = await import('../src/posting.js');
const { publishing } = await import('../src/publish/service.js');
const { discover } = await import('../src/publish/discovery.js');
const { reviewQueue } = await import('../src/publish/routes.js');
const { readEditorial } = await import('../src/publish/editorial.js');
const { cutCameraOff, looksDone, mostlyStill } = await import('../src/publish/camera.js');
forbidNetwork();

const words = (key: string) => ({ caption: `${key} #ai`, youtubeTitle: `${key}???`, youtubeDescription: `${key} #shorts` });
const itemsFor = async (key: string) => (await (await publishing()).outbox.list()).items.filter((i) => i.plan.key === key);
const routeDeps = { doFetch: fake.fetch, apiKey: () => process.env.UPLOAD_POST_API_KEY ?? '', now: Date.now };

test('a still run of looks is the camera off; a room that changes is not', () => {
  const still = Array.from({ length: 20 }, (_, t) => ({ t, dif: 0.05, avg: 50.8 }));
  const room = Array.from({ length: 30 }, (_, t) => ({ t, dif: t % 9 === 0 ? 0.5 : 3 + (t % 4), avg: 40 + (t % 5) }));
  assert.equal(mostlyStill(still), true);
  assert.equal(mostlyStill(room), false);
  // Half the cut still, half moving: counts as off; a quarter does not.
  assert.equal(mostlyStill([...still.slice(0, 11), ...room.slice(0, 10)]), true);
  assert.equal(mostlyStill([...still.slice(0, 6), ...room.slice(0, 20)]), false);
  // A still picture whose brightness moves (a slow fade) is not a card.
  assert.equal(mostlyStill(Array.from({ length: 20 }, (_, t) => ({ t, dif: 0.5, avg: 30 + t * 2 }))), false);
  assert.equal(mostlyStill(still.slice(0, 4)), false, 'too few looks say nothing');
});

test('without the key, a one-tap Post fails and approves nothing editorially', async () => {
  const pub = await publishing();
  await assert.rejects(approve({ sessionId: 'sess-m', editId: 'm1', captions: words('sess-m/m1'), now: true }, fake.fetch), /UPLOAD_POST_API_KEY/);
  assert.equal(await readEditorial(pub.store, 'sess-m/m1'), undefined);
  process.env.UPLOAD_POST_API_KEY = 'test-key';
  const report = await discover({ profiles: pub.profiles, outbox: pub.outbox, apiKey: 'test-key', doFetch: fake.fetch }, { record: true });
  assert.ok(report.ok);
  // A profile that does not exist holds the post: nothing authorized, so no editorial approval either.
  const held = await approve({ sessionId: 'sess-m', editId: 'm1', captions: words('sess-m/m1'), profileId: 'nobody', now: true }, fake.fetch);
  assert.ok(held.destinations!.every((d) => d.state === 'blocked'));
  assert.equal(await readEditorial(pub.store, 'sess-m/m1'), undefined);
  // The tap that sends is both steps, and is recorded as both.
  await approve({ sessionId: 'sess-m', editId: 'm1', captions: words('sess-m/m1'), now: true }, fake.fetch);
  assert.equal((await readEditorial(pub.store, 'sess-m/m1'))?.state, 'approved');
  assert.equal((await readEditorial(pub.store, 'sess-m/m1'))?.via, 'post');
});

test('the same account through another profile is named in plain words', async () => {
  await approve({ sessionId: 'sess-m', editId: 'm2', captions: words('sess-m/m2'), profileId: 'main', now: true }, fake.fetch);
  const err = await approve({ sessionId: 'sess-m', editId: 'm2', captions: words('sess-m/m2'), profileId: 'twin', now: true }, fake.fetch).catch((e: Error) => e);
  assert.ok(err instanceof Error);
  assert.match(err.message, /this YouTube account through the "Main" profile/);
  assert.doesNotMatch(err.message, /main\.youtube|youtube account/);
  // Nor did that refusal give the cut an editorial approval through the twin: it already had one from main's tap.
  assert.equal((await itemsFor('sess-m/m2')).length, 1);
});

test('sending a cut to one profile leaves another profile’s hold alone', async () => {
  // Gaming's autopilot is off: a rule's post of its cut is held on gaming's YouTube.
  const held = await approve({ sessionId: 'sess-g', editId: 'g1', captions: words('sess-g/g1'), auto: true }, fake.fetch);
  assert.ok(held.destinations!.every((d) => d.state === 'blocked' && d.reason === 'policy'));
  // The creator sends the same cut to main's YouTube.
  const before = fake.uploads.length;
  await approve({ sessionId: 'sess-g', editId: 'g1', captions: words('sess-g/g1'), profileId: 'main', now: true }, fake.fetch);
  assert.equal(fake.uploads.length, before + 1);
  const items = await itemsFor('sess-g/g1');
  const gaming = items.filter((i) => i.plan.profileId === 'gaming');
  assert.equal(gaming.length, 1);
  assert.equal(gaming[0]!.state, 'blocked', 'gaming’s hold is its own');
  // Sending it to gaming by hand does replace gaming's own hold.
  await approve({ sessionId: 'sess-g', editId: 'g1', captions: words('sess-g/g1'), profileId: 'gaming', now: true }, fake.fetch);
  const after = (await itemsFor('sess-g/g1')).filter((i) => i.plan.profileId === 'gaming');
  assert.equal(after.length, 2);
  assert.ok(after.some((i) => !i.hold && i.state !== 'cancelled'), after.map((i) => i.state).join());
  assert.equal(after.find((i) => i.hold?.reason === 'policy')!.state, 'cancelled');
});

test('a Short whose own stretch of the camera is the "camera off" card is held by a rule, with no episode warning', async () => {
  const pub = await publishing();
  // Its own looks, kept: the still stretch is off, the moving one is not.
  assert.match((await cutCameraOff(cam, 'off', pub.store, { look: true })).reason ?? '', /still picture/);
  assert.equal((await cutCameraOff(cam, 'on', pub.store, { look: true })).reason, undefined);
  const before = fake.uploads.length;
  const auto = await approve({ sessionId: 'sess-cam', editId: 'off', captions: words('sess-cam/off'), auto: true }, fake.fetch);
  assert.equal(fake.uploads.length, before);
  assert.ok(auto.destinations!.every((d) => d.state === 'blocked' && d.reason === 'policy' && /Camera off/.test(d.detail ?? '')));
  // The moving cut of the same session goes.
  await approve({ sessionId: 'sess-cam', editId: 'on', captions: words('sess-cam/on'), auto: true }, fake.fetch);
  assert.equal(fake.uploads.length, before + 1);
  // And the review card says so for the one cut only.
  const cards = await reviewQueue(pub, routeDeps);
  assert.match(cards.find((c) => c.key === 'sess-cam/off')!.cameraOff ?? '', /Camera off: The camera shows a still picture/);
  assert.equal(cards.find((c) => c.key === 'sess-cam/on')?.cameraOff, undefined);
});

test('a cut not looked at yet is looked at in the background, and the next list shows it', async () => {
  const pub = await publishing();
  const dir = session('sess-late', 'main', { late: [{ startSec: 2, endSec: 16 }] });
  fs.mkdirSync(path.join(dir, 'tracks'), { recursive: true });
  fs.copyFileSync(path.join(cam, 'tracks', 'creator-cam.mp4'), path.join(dir, 'tracks', 'creator-cam.mp4'));
  fs.copyFileSync(path.join(cam, 'timeline.json'), path.join(dir, 'timeline.json'));
  assert.equal((await reviewQueue(pub, routeDeps)).find((c) => c.key === 'sess-late/late')?.cameraOff, undefined);
  await looksDone();
  assert.match((await reviewQueue(pub, routeDeps)).find((c) => c.key === 'sess-late/late')?.cameraOff ?? '', /Camera off/);
});

test('a camera that cannot be read is not taken as on by a rule', async () => {
  const dir = session('sess-bad', 'main', { bad: [{ startSec: 1, endSec: 10 }] });
  fs.mkdirSync(path.join(dir, 'tracks'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tracks', 'creator-cam.mp4'), 'not a video');
  fs.copyFileSync(path.join(cam, 'timeline.json'), path.join(dir, 'timeline.json'));
  const before = fake.uploads.length;
  const auto = await approve({ sessionId: 'sess-bad', editId: 'bad', captions: words('sess-bad/bad'), auto: true }, fake.fetch);
  assert.equal(fake.uploads.length, before);
  assert.ok(auto.destinations!.every((d) => d.state === 'blocked' && /could not be looked at/.test(d.detail ?? '')));
});

test("an episode whose edit found the camera off for a stretch says so on its review card, not only to autopilot", async () => {
  const dir = session('sess-ep', 'main', {});
  fs.mkdirSync(path.join(dir, 'episode'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'episode', 'episode.mp4'), 'video sess-ep/episode');
  fs.writeFileSync(path.join(dir, 'episode', 'episode.json'), JSON.stringify({ kind: 'episode', title: 'Ep', cameraOff: [{ atSec: 62, untilSec: 74, kind: 'still' }] }));
  const pub = await publishing();
  const card = (await reviewQueue(pub, routeDeps)).find((c) => c.key === 'sess-ep/episode');
  assert.ok(card, 'the episode is offered');
  assert.match(card.cameraOff ?? '', /Camera off: The camera shows no picture .* 12 s .*1:02-1:14/);
  // One with no such stretch says nothing.
  fs.writeFileSync(path.join(dir, 'episode', 'episode.json'), JSON.stringify({ kind: 'episode', title: 'Ep2' }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await reviewQueue(pub, routeDeps)).find((c) => c.key === 'sess-ep/episode')?.cameraOff, undefined);
});
