/**
 * Automated recorded-session test: starts the engine, opens the built studio
 * in headless Chrome with a fake camera and mic, plays a short Blind Auction
 * against the real cohost with recording on, ends it, and checks the project
 * folder that comes out: camera, mic, the cohost's voice and the events, all
 * on one timeline.
 *
 * Needs FAL_KEY. Makes real, billed calls (well under a minute of session).
 *
 *   pnpm test:record
 *   pnpm test:record -- --seconds 40
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Timeline } from '@yapped/shared';
import { projectsDir, studioDist } from '../src/config.js';
import { probe } from '../src/ffmpeg.js';
import { startEngine } from '../src/server.js';

function findChrome(): string {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
  ].filter((p): p is string => !!p);
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error('Chrome not found. Set CHROME_PATH to its location.');
  return found;
}

const secondsArg = process.argv.indexOf('--seconds');
const seconds = secondsArg > -1 ? Number(process.argv[secondsArg + 1]) : 25;
if (!Number.isFinite(seconds) || seconds < 10) throw new Error('--seconds must be a number of at least 10');
if (!fs.existsSync(path.join(studioDist, 'index.html'))) throw new Error('Studio is not built. Run "pnpm build" first (pnpm test:record does this for you).');

const deck = 'dream-pizza';
const port = 4748;
const startedAt = Date.now();
const engine = await startEngine(port);
const profile = await fsp.mkdtemp(path.join(os.tmpdir(), 'yapped-chrome-'));
const chrome = spawn(
  findChrome(),
  [
    '--headless=new',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${profile}`,
    `http://127.0.0.1:${port}/?livetest=${seconds}&deck=${deck}`,
  ],
  { stdio: 'ignore', windowsHide: true },
);
console.log(`Playing and recording ${seconds} s of "${deck}" with a fake camera and mic in headless Chrome…`);

/** The project this run produced: the newest folder whose timeline already includes the cohost's voice. */
async function findProject(): Promise<{ dir: string; timeline: Timeline } | null> {
  for (const name of (await fsp.readdir(projectsDir)).sort().reverse()) {
    if (name.startsWith('_')) continue;
    const dir = path.join(projectsDir, name);
    const stat = await fsp.stat(dir).catch(() => null);
    if (!stat?.isDirectory() || stat.birthtimeMs < startedAt - 1000) continue;
    const raw = await fsp.readFile(path.join(dir, 'timeline.json'), 'utf8').catch(() => null);
    if (!raw) continue;
    const timeline = JSON.parse(raw) as Timeline;
    // The preview exists from the moment ffmpeg starts writing it. Wait until it has stopped growing,
    // or the checks below read half a file.
    const preview = await fsp.stat(path.join(dir, 'preview.mp4')).catch(() => null);
    if (timeline.tracks.some((track) => track.id === 'cohost-voice') && preview && preview.size > 0 && Date.now() - preview.mtimeMs > 3000) return { dir, timeline };
  }
  return null;
}

/** Loudness (root mean square, 0 to 32768) of a stretch of a 16-bit mono WAV. */
function loudness(wav: Buffer, sampleRate: number, fromSec: number, toSec: number): number {
  const from = 44 + Math.max(0, Math.round(fromSec * sampleRate)) * 2;
  const to = Math.min(wav.length, 44 + Math.round(toSec * sampleRate) * 2);
  let sum = 0;
  let count = 0;
  for (let i = from; i + 1 < to; i += 2, count++) sum += wav.readInt16LE(i) ** 2;
  return count ? Math.sqrt(sum / count) : 0;
}

let exitCode = 1;
try {
  let found: Awaited<ReturnType<typeof findProject>> = null;
  const deadline = Date.now() + (seconds + 120) * 1000;
  let chromeExited = false;
  chrome.once('exit', () => (chromeExited = true));
  while (!found && Date.now() < deadline && !chromeExited) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    found = await findProject();
  }
  if (!found) throw new Error(chromeExited ? 'Chrome exited before a recording was saved' : 'Timed out waiting for the recording to be saved');
  const { dir, timeline } = found;
  console.log(`\nProject: ${dir}`);

  const checks: [string, boolean, string][] = [];
  const track = (id: string) => timeline.tracks.find((t) => t.id === id);
  for (const id of ['creator-cam', 'creator-mic', 'cohost-voice']) {
    const t = track(id);
    const file = t && path.join(dir, t.file);
    const info = file && fs.existsSync(file) ? await probe(file) : null;
    checks.push([`${id} is on the timeline and on disk`, !!info && info.durationSec > 0, info ? `${info.durationSec.toFixed(1)} s` : 'missing']);
  }

  const events = timeline.events ? (await fsp.readFile(path.join(dir, timeline.events), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as Record<string, any>) : [];
  const ofType = (type: string) => events.filter((e) => e.type === type);
  const replies = ofType('cohost-reply');
  checks.push(['Events are saved', events.length > 0, `${events.length} events`]);
  checks.push(['Events are in order on the session clock', events.every((e, i) => e.t >= 0 && (i === 0 || e.t >= events[i - 1]!.t)), '']);
  // The game's conductor is the reader's voice now; older engines wrote its lines as "producer".
  const conducted = ofType('producer').length + ofType('reader').length;
  checks.push(['The reader and the game are in the events', conducted > 0 && ofType('game').length > 0, `${conducted} reader lines, ${ofType('game').length} board changes`]);
  // The fake microphone beeps, which can cut the cohost off before a word is out. One whole reply is enough.
  const heard = replies.filter((r) => r.durationSec > 0 && typeof r.text === 'string' && r.text);
  checks.push(['The cohost spoke, with words and timing', heard.length > 0, `${heard.length} of ${replies.length} replies heard`]);
  checks.push(['Everything falls inside the recording', events.every((e) => e.t <= timeline.durationSec + 2), `recording is ${timeline.durationSec.toFixed(1)} s`]);
  const preview = fs.existsSync(path.join(dir, 'preview.mp4')) ? await probe(path.join(dir, 'preview.mp4')) : null;
  checks.push([
    'A watchable preview with picture and sound was made',
    !!preview && preview.streams.some((s) => s.codec_type === 'video') && preview.streams.some((s) => s.codec_type === 'audio'),
    preview ? `${preview.durationSec.toFixed(1)} s` : 'missing',
  ]);
  checks.push(['The deck that was played is saved with the project', fs.existsSync(path.join(dir, 'deck', `${deck}.json`)), '']);

  // The cohost's audio must sit where the events say it was heard: sound during a reply, silence before the first one.
  const cohost = track('cohost-voice');
  // The first reply that was heard: one cut off before a word was out has no sound to find.
  const first = heard[0];
  if (cohost && first) {
    const wav = await fsp.readFile(path.join(dir, cohost.file));
    const during = loudness(wav, cohost.sampleRate!, first.t, first.t + Math.min(first.durationSec, 1));
    const before = loudness(wav, cohost.sampleRate!, Math.max(0, first.t - 0.5), first.t - 0.02);
    checks.push(['The cohost track has sound where its first reply is, and silence before', during > 200 && before < 20, `loudness ${during.toFixed(0)} during, ${before.toFixed(0)} before`]);
  }

  console.log('');
  for (const [name, pass, detail] of checks) console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`);
  console.log('\nFirst events:');
  for (const e of events.filter((e) => ['producer', 'cohost-reply'].includes(e.type)).slice(0, 8)) {
    console.log(`  ${String(e.t.toFixed(1)).padStart(5)} s  ${e.type === 'producer' ? 'PRODUCER' : 'COHOST  '}  ${String(e.text).slice(0, 90)}`);
  }
  const pass = checks.every(([, ok]) => ok);
  console.log(pass ? '\nRecorded-session test passed.' : '\nRecorded-session test FAILED.');
  exitCode = pass ? 0 : 1;
} catch (err) {
  console.error(`\nRecorded-session test FAILED: ${err instanceof Error ? err.message : err}`);
} finally {
  chrome.removeAllListeners('exit');
  chrome.kill();
  await engine.close();
  await fsp.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
}
process.exit(exitCode);
