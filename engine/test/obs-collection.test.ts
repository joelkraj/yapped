import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { buildCollection, buildProfile, CAMERA_HOLES, COLLECTION_NAME, DEFAULT_COLLECTION, obsWindow, SOURCE_NAMES, TRACKS, WATCH_HOLE } from '../src/show/obs-collection.js';
import { OBS_SCENES } from '../src/show/obs-link.js';

/**
 * The OBS scene collection and profile Yapped makes for Joel to import. What matters is what OBS would
 * do with them: the camera lands in the page's hole in every scene, every sound reaches the program mix
 * once and its own recording track, nothing is played back into the room, a missing camera window stays
 * blank, and the recording survives being cut off. The react scene adds the watch window in a large hole
 * of its own, and the collection is "Yapped 2" so it is never taken for the first one.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const CSS = fs.readFileSync(path.join(repo, 'studio', 'src', 'program', 'program.css'), 'utf8');
type Box = { x: number; y: number; width: number; height: number };
/** A '.scene-<which> <cls> { left; top; width; height }' rule of the program page, as a box. */
function cssBox(which: string, cls: string): Box | null {
  const rule = new RegExp(`\\.scene-${which} \\.${cls} \\{ left: (\\d+)px; top: (\\d+)px; width: (\\d+)px; height: (\\d+)px; \\}`).exec(CSS);
  if (!rule) return null;
  const [x, y, width, height] = rule.slice(1).map(Number) as [number, number, number, number];
  return { x, y, width, height };
}
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const URL_WITH_KEY = 'http://127.0.0.1:4748/?key=test-key-1234567890';

type Source = { name: string; id: string; uuid: string; settings: Record<string, any>; mixers: number; monitoring_type: number };
const collection = buildCollection({ ...DEFAULT_COLLECTION, programUrl: URL_WITH_KEY }) as unknown as { name: string; scene_order: { name: string }[]; sources: Source[]; current_program_scene: string };
const byName = (name: string) => collection.sources.find((s) => s.name === name)!;
const scenes = collection.sources.filter((s) => s.id === 'scene');
const bit = (n: number) => 1 << (n - 1);

test('the collection is "Yapped 2" with the six program scenes, and none of Joel\'s own', () => {
  assert.equal(collection.name, 'Yapped 2');
  assert.equal(COLLECTION_NAME, 'Yapped 2');
  assert.equal(collection.scene_order.length, 6);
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

test('the react scene is the camera small top right, the watch window large, and the page over both, bottom first', () => {
  const items = byName('Yapped React').settings.items as { name: string; pos: { x: number; y: number }; bounds: { x: number; y: number }; bounds_type: number; id: number }[];
  assert.deepEqual(items.map((i) => i.name), [SOURCE_NAMES.camera, SOURCE_NAMES.watch, SOURCE_NAMES.program, SOURCE_NAMES.mic, SOURCE_NAMES.studio]);
  const place = (i: (typeof items)[number]) => ({ x: i.pos.x, y: i.pos.y, width: i.bounds.x, height: i.bounds.y });
  assert.deepEqual(place(items[0]!), { x: 1416, y: 48, width: 456, height: 256 });
  assert.deepEqual(place(items[1]!), { x: 48, y: 48, width: 1344, height: 756 });
  assert.equal(items[1]!.bounds_type, 2, 'the watch window is fitted whole inside its hole');
  assert.deepEqual(new Set(items.map((i) => i.id)).size, items.length, 'each item has an id of its own');
  // The page leaves exactly these holes.
  assert.deepEqual(cssBox('react', 'p-cam'), CAMERA_HOLES.react);
  assert.deepEqual(cssBox('react', 'p-watch'), { ...WATCH_HOLE });
  assert.ok(!overlaps(CAMERA_HOLES.react!, WATCH_HOLE), 'the two holes do not overlap');
  // Every other scene is as it was: no watch window.
  for (const s of scenes.filter((one) => one.name !== 'Yapped React')) {
    assert.ok(!(s.settings.items as { name: string }[]).some((i) => i.name === SOURCE_NAMES.watch), `${s.name} has no watch window`);
  }
});

test('the react page paints its background round both holes and over neither', () => {
  // The background sheet is one path: the canvas, then each hole cut out of it (even-odd).
  const sheet = /\.p-stage\.scene-react::before \{[^}]*clip-path: path\(evenodd, '([^']+)'\)/.exec(CSS);
  assert.ok(sheet, 'the react scene has its background sheet');
  const shapes = sheet[1]!.split(/(?=M)/).map((part) => {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const [, cmd, args] of part.matchAll(/([MHVAZ])([^MHVAZ]*)/g)) {
      const n = args!.trim().split(/[\s,]+/).filter(Boolean).map(Number);
      if (cmd === 'M') xs.push(n[0]!), ys.push(n[1]!);
      if (cmd === 'H') xs.push(n[0]!);
      if (cmd === 'V') ys.push(n[0]!);
      if (cmd === 'A') xs.push(n[5]!), ys.push(n[6]!);
    }
    return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  });
  assert.deepEqual(shapes, [{ x: 0, y: 0, width: 1920, height: 1080 }, { ...WATCH_HOLE }, CAMERA_HOLES.react]);
  // The holes themselves paint nothing there (in the other scenes the camera's shadow is the background).
  assert.match(CSS, /\.scene-react \.p-cam,\n\.scene-react \.p-watch \{ box-shadow: none; \}/);
});

test("the pair's line sits clear of every hole in every scene", () => {
  const rule = /\n\.p-pair \{ position: absolute; right: (\d+)px; bottom: (\d+)px; height: (\d+)px; max-width: (\d+)px;/.exec(CSS);
  assert.ok(rule, 'the pair line has its place');
  const [right, bottom, height, width] = rule.slice(1).map(Number) as [number, number, number, number];
  // At its widest.
  const pair = { x: 1920 - right - width, y: 1080 - bottom - height, width, height };
  assert.ok(pair.x >= 0 && pair.y >= 0);
  assert.ok(!/\.scene-[a-z]+ \.p-pair/.test(CSS), 'one place for every scene');
  const holes = [...Object.values(CAMERA_HOLES).filter((one): one is Box => !!one), WATCH_HOLE];
  for (const hole of holes) assert.ok(!overlaps(pair, hole), `the pair line misses the hole at ${hole.x},${hole.y}`);
  // Nor does it sit on a board, a lower third or a chat line.
  for (const which of ['challenge', 'ending', 'react', 'chat']) {
    for (const cls of ['p-board', 'p-item', 'p-chat']) {
      const box = cssBox(which, cls);
      if (box) assert.ok(!overlaps(pair, box), `the pair line misses ${which}'s ${cls}`);
    }
  }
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

test('the watch window is captured like the camera: by exact title, as Windows Graphics Capture, with no sound of its own', () => {
  const watch = byName(SOURCE_NAMES.watch);
  const camera = byName(SOURCE_NAMES.camera);
  assert.equal(watch.id, 'window_capture');
  assert.equal(watch.settings.window, 'Yapped watch - Google Chrome:Chrome_WidgetWin_1:chrome.exe');
  assert.deepEqual({ ...watch.settings, window: '' }, { ...camera.settings, window: '' }, 'every other setting the same as the camera');
  assert.equal(watch.settings.priority, 1);
  assert.equal(watch.settings.method, 2);
  assert.equal(watch.settings.capture_audio, false, "the clip's sound comes once, through the studio sound");
  assert.equal(watch.mixers, 0);
  const other = buildCollection({ ...DEFAULT_COLLECTION, programUrl: URL_WITH_KEY, watchWindow: { ...DEFAULT_COLLECTION.watchWindow, title: 'Yapped watch - Profile 2 - Google Chrome' } }) as unknown as typeof collection;
  assert.equal(other.sources.find((s) => s.name === SOURCE_NAMES.watch)!.settings.window, 'Yapped watch - Profile 2 - Google Chrome:Chrome_WidgetWin_1:chrome.exe');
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
  assert.equal(value('Name'), 'Yapped 2');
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
  const made = JSON.parse(fs.readFileSync(path.join(real, 'Yapped-2.json'), 'utf8')) as typeof collection;
  assert.equal(made.name, 'Yapped 2');
  assert.equal(made.sources.find((s) => s.name === SOURCE_NAMES.program)!.settings.url, 'http://127.0.0.1:4748/?key=script-test-key-abcdefghij');
  assert.ok(fs.existsSync(path.join(real, 'Yapped-2-profile', 'basic.ini')));
  assert.ok(fs.existsSync(path.join(real, 'Yapped-2-profile', 'recordEncoder.json')));
  assert.ok(!fs.existsSync(path.join(real, 'Yapped.json')) && !fs.existsSync(path.join(real, 'Yapped-profile')), 'nothing under the old name');
  // It says how to import it, and which two windows OBS will look for.
  assert.match(said, /Scene Collection > Import > Yapped-2\.json, then Scene Collection > Yapped 2; Profile > Import > the Yapped-2-profile folder/);
  assert.match(said, /camera: Yapped camera - Google Chrome/);
  assert.match(said, /watch: +Yapped watch - Google Chrome/);

  const shown = path.join(scratch, 'example');
  const told = run('--example', '--out', shown);
  assert.match(told, /Yapped-2\.example\.json/);
  assert.match(told, /Yapped camera - Google Chrome/);
  assert.match(told, /Yapped watch - Google Chrome/);
  const example = fs.readFileSync(path.join(shown, 'Yapped-2.example.json'), 'utf8');
  assert.ok(example.includes('?key=PROGRAM_KEY') && !example.includes('script-test-key'));
  assert.equal(fs.readFileSync(path.join(repo, 'config', 'obs', 'Yapped-2.example.json'), 'utf8'), example, 'the committed example is what the script makes');
  assert.ok(!fs.existsSync(path.join(repo, 'config', 'obs', 'Yapped.example.json')), 'the old example is retired, so it cannot be imported by mistake');
  // The real ones are ignored by git: they carry the key.
  const ignored = fs.readFileSync(path.join(repo, 'config', 'obs', '.gitignore'), 'utf8');
  assert.match(ignored, /^Yapped-2\.json$/m);
  assert.match(ignored, /^Yapped\.json$/m);

  // Other window titles: taken, and refused when they could not be matched or would be one window twice.
  const titled = path.join(scratch, 'titled');
  run('--out', titled, '--watch-title', 'Yapped watch - Work - Google Chrome');
  const titledMade = JSON.parse(fs.readFileSync(path.join(titled, 'Yapped-2.json'), 'utf8')) as typeof collection;
  assert.equal(titledMade.sources.find((s) => s.name === SOURCE_NAMES.watch)!.settings.window, 'Yapped watch - Work - Google Chrome:Chrome_WidgetWin_1:chrome.exe');
  assert.throws(() => run('--out', path.join(scratch, 'same'), '--watch-title', 'Yapped camera - Google Chrome'));
  assert.throws(() => run('--out', path.join(scratch, 'blank'), '--watch-title', '  '));
  assert.ok(!fs.existsSync(path.join(scratch, 'same')) && !fs.existsSync(path.join(scratch, 'blank')), 'nothing written for a refused title');

  const obsOwn = path.join(scratch, 'appdata', 'obs-studio', 'basic', 'scenes');
  assert.throws(() => run('--out', obsOwn));
  assert.ok(!fs.existsSync(obsOwn), "nothing was written into OBS's folder");
});
