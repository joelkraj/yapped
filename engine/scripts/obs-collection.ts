import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultPort, repoRoot } from '../src/config.js';
import { buildCollection, buildProfile, COLLECTION_NAME, DEFAULT_COLLECTION, PROFILE_NAME } from '../src/show/obs-collection.js';
import { programKey, programPortFor } from '../src/show/program-server.js';

/**
 * Makes the "Yapped 2" scene collection and profile for OBS 33, as files to import by hand:
 *
 *   pnpm --filter @yapped/engine obs-collection [--camera-title "Yapped camera - Google Chrome"]
 *     [--watch-title "Yapped watch - Google Chrome"] [--mic <WASAPI device id>]
 *     [--record-path E:/Yapped/obs] [--fps 30] [--example] [--out <folder>]
 *
 * It writes config/obs/Yapped-2.json (the collection; it holds the program key, so git ignores it) and
 * config/obs/Yapped-2-profile/ (the profile). In OBS: Scene Collection, Import, pick Yapped-2.json, then
 * pick "Yapped 2" in the Scene Collection menu; Profile, Import, pick the Yapped-2-profile folder. It never
 * writes into OBS's own settings folder, and never touches the "Just Chatting" collection, the
 * "shorts_factory" profile or a first "Yapped" collection Joel may have imported before.
 *
 * --example writes config/obs/Yapped-2.example.json instead, with PROGRAM_KEY where the key goes, which
 * is the one kept in git so the layout can be read and reviewed.
 */

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

const example = process.argv.includes('--example');
const out = path.resolve(arg('out') ?? path.join(repoRoot, 'config', 'obs'));
// OBS's own folder holds Joel's collections and profiles; importing is the only way in.
const obsSettings = path.resolve(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'obs-studio');
if (`${out}${path.sep}`.toLowerCase().startsWith(`${obsSettings}${path.sep}`.toLowerCase())) {
  console.error("This never writes into OBS's own settings folder. Write the files elsewhere and import them in OBS.");
  process.exit(1);
}

const port = programPortFor(defaultPort);
if (port === null || port === 0) {
  console.error('The program is switched off (YAPPED_PROGRAM_PORT=off), so there is nothing for OBS to show.');
  process.exit(1);
}
const key = example ? 'PROGRAM_KEY' : programKey();
const fps = Number(arg('fps') ?? DEFAULT_COLLECTION.fps);
if (!Number.isInteger(fps) || fps < 10 || fps > 120) throw new Error('--fps takes a whole number of frames per second, like 30.');

/** A window title as given, or the default. A title OBS cannot match by (empty, or over a line) is refused. */
function title(name: string, fallback: string): string {
  const given = arg(name);
  if (given === undefined) return fallback;
  const tidy = given.trim();
  if (!tidy || tidy.startsWith('--') || /[\r\n]/.test(tidy) || tidy.length > 200) {
    console.error(`--${name} takes the window's title as Windows shows it, like "${fallback}".`);
    process.exit(1);
  }
  return tidy;
}
const cameraTitle = title('camera-title', DEFAULT_COLLECTION.cameraWindow.title);
const watchTitle = title('watch-title', DEFAULT_COLLECTION.watchWindow.title);
if (cameraTitle === watchTitle) {
  console.error('The camera window and the watch window need different titles, or OBS would show one window in both places.');
  process.exit(1);
}

const collection = buildCollection({
  ...DEFAULT_COLLECTION,
  programUrl: `http://127.0.0.1:${port}/?key=${encodeURIComponent(key)}`,
  cameraWindow: { ...DEFAULT_COLLECTION.cameraWindow, title: cameraTitle },
  watchWindow: { ...DEFAULT_COLLECTION.watchWindow, title: watchTitle },
  micDevice: arg('mic') ?? DEFAULT_COLLECTION.micDevice,
  fps,
});
const profile = buildProfile({ recordPath: arg('record-path') ?? path.join(os.homedir(), 'Videos', 'Yapped').replace(/\\/g, '/'), fps });

const profileDir = path.join(out, 'Yapped-2-profile');
fs.mkdirSync(profileDir, { recursive: true });
const collectionName = example ? 'Yapped-2.example.json' : 'Yapped-2.json';
const collectionFile = path.join(out, collectionName);
fs.writeFileSync(collectionFile, `${JSON.stringify(collection, null, 2)}\n`);
for (const [name, text] of Object.entries(profile)) fs.writeFileSync(path.join(profileDir, name), text);

// The address itself is not printed: it carries the program key.
console.log(`Wrote ${collectionFile} (program on port ${port}) and ${profileDir}.`);
if (example) console.log('This example has PROGRAM_KEY where the key goes, so OBS cannot open the program with it: run the command without --example for the files to import.');
console.log(`In OBS: Scene Collection > Import > ${example ? 'Yapped-2.json' : collectionName}, then Scene Collection > ${COLLECTION_NAME}; Profile > Import > the Yapped-2-profile folder, then Profile > ${PROFILE_NAME}.`);
console.log('OBS looks for two windows by their exact titles; keep both open, uncovered and not minimised:');
console.log(`  camera: ${cameraTitle}`);
console.log(`  watch:  ${watchTitle}`);
console.log('Then run the device test in docs/studio/sources.md before relying on it.');
