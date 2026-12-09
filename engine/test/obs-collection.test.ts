import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { buildCollection, buildProfile, CAMERA_HOLES, DEFAULT_COLLECTION, obsWindow, SOURCE_NAMES, TRACKS } from '../src/show/obs-collection.js';
import { OBS_SCENES } from '../src/show/obs-link.js';

/**
 * The OBS scene collection and profile Yapped makes for Joel to import. What matters is what OBS would
 * do with them: the camera lands in the page's hole in every scene, every sound reaches the program mix
 * once and its own recording track, nothing is played back into the room, a missing camera window stays
 * blank, and the recording survives being cut off.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const URL_WITH_KEY = 'http://127.0.0.1:4748/?key=test-key-1234567890';

type Source = { name: string; id: string; uuid: string; settings: Record<string, any>; mixers: number; monitoring_type: number };
const collection = buildCollection({ ...DEFAULT_COLLECTION, programUrl: URL_WITH_KEY }) as unknown as { name: string; scene_order: { name: string }[]; sources: Source[]; current_program_scene: string };
const byName = (name: string) => collection.sources.find((s) => s.name === name)!;
const scenes = collection.sources.filter((s) => s.id === 'scene');
const bit = (n: number) => 1 << (n - 1);

test('the collection is "Yapped" with the six program scenes, and none of Joel\'s own', () => {
  assert.equal(collection.name, 'Yapped');
  assert.deepEqual(collection.scene_order.map((s) => s.name), ['Yapped Challenge', 'Yapped Conversation', 'Yapped Chat', 'Yapped React', 'Yapped Break', 'Yapped Ending']);
  assert.deepEqual(scenes.map((s) => s.name).sort(), Object.values(OBS_SCENES).sort());
  assert.ok(!JSON.stringify(collection).includes('Just Chatting'));
  assert.ok(!JSON.stringify(collection).includes('NVIDIA Broadcast'), 'OBS does not open a camera device: the studio owns it');
  const uuids = collection.sources.map((s) => s.uuid);
  assert.equal(new Set(uuids).size, uuids.length);
  // Made again, the same file: a re-import replaces rather than duplicates.
  assert.deepEqual(buildCollection({ ...DEFAULT_COLLECTION, programUrl: URL_WITH_KEY }), collection);
});

test('every scene shows the one program page over the camera, and the camera fills the page\'s hole exactly', () => {
  // The holes as the program page actually draws them, read from its stylesheet.
  const css = fs.readFileSync(path.join(repo, 'studio', 'src', 'program', 'program.css'), 'utf8');
  for (const [which, name] of Object.entries(OBS_SCENES) as [keyof typeof OBS_SCENES, string][]) {
    const items = byName(name).settings.items as { name: string; source_uuid: string; pos: { x: number; y: number }; bounds: { x: number; y: number }; bounds_type: number }[];
    const names = items.map((i) => i.name);
    const page = names.indexOf(SOURCE_NAMES.program);
    assert.ok(page >= 0, `${name} has the program page`);
    for (const i of items) assert.equal(i.source_uuid, byName(i.name).uuid, 'every item points at a real source');
    const rule = new RegExp(`\\.scene-${which} \\.p-cam \\{ left: (\\d+)px; top: (\\d+)px; width: (\\d+)px; height: (\\d+)px; \\}`).exec(css);
    const camera = items.find((i) => i.name === SOURCE_NAMES.camera);
    if (!rule) {
      assert.equal(CAMERA_HOLES[which], null);
      assert.equal(camera, undefined, `${name} has no hole, so no camera`);
      continue;
    }
    assert.ok(camera, `${name} has the camera`);
    assert.ok(names.indexOf(SOURCE_NAMES.camera) < page, 'the camera sits under the page, showing through its hole');
    const [x, y, w, h] = rule.slice(1).map(Number);
    assert.deepEqual({ x: camera.pos.x, y: camera.pos.y, w: camera.bounds.x, h: camera.bounds.y }, { x, y, w, h });
    assert.equal(camera.bounds_type, 2, 'fitted whole inside the hole');
  }
  // The react scene keeps the camera small, top right: the large place on the left is for what is reacted to.
  assert.deepEqual(CAMERA_HOLES.react, { x: 1416, y: 48, width: 456, height: 256 });
  assert.ok(css.includes('.scene-react .p-cam { left: 1416px; top: 48px; width: 456px; height: 256px; }'), 'the page leaves the same hole');
});

test('the page has the program address, makes no sound and gets no control of OBS', () => {
  const page = byName(SOURCE_NAMES.program);
  assert.equal(page.id, 'browser_source');
  assert.equal(page.settings.url, URL_WITH_KEY);
  assert.equal(page.settings.width, 1920);
  assert.equal(page.settings.height, 1080);
  assert.equal(page.settings.reroute_audio, false);
  assert.equal(page.mixers, 0);
  assert.equal(page.settings.webpage_control_level, 0);
  assert.equal(page.settings.shutdown, false, 'kept running between scenes, so a scene change never reloads it');
});

test('the camera window must match by exact title: a missing window is blank, never another studio window', () => {
  const camera = byName(SOURCE_NAMES.camera);
  assert.equal(camera.id, 'window_capture');
  assert.equal(camera.settings.priority, 1);
  assert.equal(camera.settings.window, 'Yapped camera - Google Chrome:Chrome_WidgetWin_1:chrome.exe');
  assert.equal(camera.settings.capture_audio, false, 'the camera window brings no sound of its own');
  assert.equal(camera.mixers, 0);
  assert.equal(obsWindow('a:b#c', 'K', 'x.exe'), 'a#3Ab#22c:K:x.exe');
});

test('sound: mic and studio each reach the program mix once and a track of their own; nothing is monitored', () => {
  const audio = collection.sources.filter((s) => s.mixers);
  assert.deepEqual(audio.map((s) => s.name).sort(), [SOURCE_NAMES.mic, SOURCE_NAMES.studio].sort(), 'no desktop capture beside the studio sound, so the cohost is not heard twice');
  const mic = byName(SOURCE_NAMES.mic);
  const studio = byName(SOURCE_NAMES.studio);
  assert.equal(mic.id, 'wasapi_input_capture');
  assert.equal(studio.id, 'wasapi_process_output_capture');
  assert.equal(mic.mixers, bit(TRACKS.program) | bit(TRACKS.mic));
  assert.equal(studio.mixers, bit(TRACKS.program) | bit(TRACKS.studio));
  for (const s of collection.sources) assert.equal(s.monitoring_type, 0, `${s.name} is not played back into the room`);
  assert.ok(!collection.sources.some((s) => s.id === 'wasapi_output_capture'));
});

test('the profile records hybrid MP4 with NVENC and all three tracks, and sets no stream destination', () => {
  const profile = buildProfile({ recordPath: 'E:/Yapped/obs', fps: 30 });
  const ini = profile['basic.ini'];
  const value = (key: string) => new RegExp(`^${key}=(.*)$`, 'm').exec(ini)?.[1];
  assert.equal(value('RecFormat2'), 'hybrid_mp4');
  assert.equal(value('RecEncoder'), 'obs_nvenc_h264_tex');
  assert.equal(Number(value('RecTracks')), bit(1) | bit(2) | bit(3));
  assert.equal(value('TrackIndex'), '1', 'a stream would carry the program mix only');
  assert.equal(value('RecFilePath'), 'E:/Yapped/obs');
  assert.equal(value('Mode'), 'Advanced');
  assert.equal(value('Name'), 'Yapped');
  assert.ok(!/server|key|service/i.test(ini), 'nothing about where a stream goes');
  assert.equal(JSON.parse(profile['recordEncoder.json']).rate_control, 'CQP');
});

test("the script never prints the key, matches the committed example, and will not write into OBS's own folder", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-obs-collection-'));
  const env = { ...process.env, YAPPED_PROJECTS: path.join(scratch, 'projects'), YAPPED_PROGRAM_KEY: 'script-test-key-abcdefghij', YAPPED_PROGRAM_PORT: '', YAPPED_PORT: '4747', APPDATA: path.join(scratch, 'appdata') };
  const run = (...args: string[]) =>
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/obs-collection.ts', ...args], { cwd: path.join(repo, 'engine'), env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

  const real = path.join(scratch, 'real');
  const said = run('--out', real);
  assert.ok(!said.includes('script-test-key'), 'the address with its key is not printed');
  const made = JSON.parse(fs.readFileSync(path.join(real, 'Yapped.json'), 'utf8')) as typeof collection;
  assert.equal(made.sources.find((s) => s.name === SOURCE_NAMES.program)!.settings.url, 'http://127.0.0.1:4748/?key=script-test-key-abcdefghij');
  assert.ok(fs.existsSync(path.join(real, 'Yapped-profile', 'basic.ini')));
  assert.ok(fs.existsSync(path.join(real, 'Yapped-profile', 'recordEncoder.json')));

  const shown = path.join(scratch, 'example');
  run('--example', '--out', shown);
  const example = fs.readFileSync(path.join(shown, 'Yapped.example.json'), 'utf8');
  assert.ok(example.includes('?key=PROGRAM_KEY') && !example.includes('script-test-key'));
  assert.equal(fs.readFileSync(path.join(repo, 'config', 'obs', 'Yapped.example.json'), 'utf8'), example, 'the committed example is what the script makes');
  // The real one is ignored by git: it carries the key.
  assert.match(fs.readFileSync(path.join(repo, 'config', 'obs', '.gitignore'), 'utf8'), /^Yapped\.json$/m);

  const obsOwn = path.join(scratch, 'appdata', 'obs-studio', 'basic', 'scenes');
  assert.throws(() => run('--out', obsOwn));
  assert.ok(!fs.existsSync(obsOwn), "nothing was written into OBS's folder");
});
