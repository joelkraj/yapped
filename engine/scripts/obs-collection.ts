import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultPort, repoRoot } from '../src/config.js';
import { buildCollection, buildProfile, DEFAULT_COLLECTION } from '../src/show/obs-collection.js';
import { programKey, programPortFor } from '../src/show/program-server.js';

/**
 * Makes the "Yapped" scene collection and profile for OBS 33, as files to import by hand:
 *
 *   pnpm --filter @yapped/engine obs-collection [--camera-title "Yapped camera - Google Chrome"]
 *     [--mic <WASAPI device id>] [--record-path E:/Yapped/obs] [--fps 30] [--example] [--out <folder>]
 *
 * It writes config/obs/Yapped.json (the collection; it holds the program key, so git ignores it) and
 * config/obs/Yapped-profile/ (the profile). In OBS: Scene Collection, Import, pick Yapped.json; Profile,
 * Import, pick the Yapped-profile folder. It never writes into OBS's own settings folder, and never
 * touches the "Just Chatting" collection or the "shorts_factory" profile.
 *
 * --example writes config/obs/Yapped.example.json instead, with PROGRAM_KEY where the key goes, which is
 * the one kept in git so the layout can be read and reviewed.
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

const collection = buildCollection({
  ...DEFAULT_COLLECTION,
  programUrl: `http://127.0.0.1:${port}/?key=${encodeURIComponent(key)}`,
  cameraWindow: { ...DEFAULT_COLLECTION.cameraWindow, title: arg('camera-title') ?? DEFAULT_COLLECTION.cameraWindow.title },
  micDevice: arg('mic') ?? DEFAULT_COLLECTION.micDevice,
  fps,
});
const profile = buildProfile({ recordPath: arg('record-path') ?? path.join(os.homedir(), 'Videos', 'Yapped').replace(/\\/g, '/'), fps });

fs.mkdirSync(path.join(out, 'Yapped-profile'), { recursive: true });
const collectionFile = path.join(out, example ? 'Yapped.example.json' : 'Yapped.json');
fs.writeFileSync(collectionFile, `${JSON.stringify(collection, null, 2)}\n`);
for (const [name, text] of Object.entries(profile)) fs.writeFileSync(path.join(out, 'Yapped-profile', name), text);

// The address itself is not printed: it carries the program key.
console.log(`Wrote ${collectionFile} (program on port ${port}) and ${path.join(out, 'Yapped-profile')}.`);
console.log('In OBS: Scene Collection > Import > Yapped.json, then Profile > Import > the Yapped-profile folder.');
console.log('Then run the device test in docs/studio/sources.md before relying on it.');
