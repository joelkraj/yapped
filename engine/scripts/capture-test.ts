/**
 * Automated capture test: starts the engine, opens the built studio in
 * headless Chrome with a fake camera and mic, records, and prints the report.
 * This proves the pipeline; the real test is the same page with real devices.
 *
 *   pnpm test:capture                 (20 seconds)
 *   pnpm test:capture -- --seconds 600
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { CaptureReport } from '@yapped/shared';
import { studioDist } from '../src/config.js';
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
const seconds = secondsArg > -1 ? Number(process.argv[secondsArg + 1]) : 20;
if (!Number.isFinite(seconds) || seconds < 6) throw new Error('--seconds must be a number of at least 6');

if (!fs.existsSync(path.join(studioDist, 'index.html'))) {
  throw new Error('Studio is not built. Run "pnpm build" first (pnpm test:capture does this for you).');
}

const port = 4748;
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
    `http://127.0.0.1:${port}/?autostart=${seconds}`,
  ],
  { stdio: 'ignore', windowsHide: true },
);

console.log(`Recording ${seconds} s from a fake camera and mic in headless Chrome…`);

let exitCode = 1;
try {
  const report = await new Promise<CaptureReport>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for the recording to finish')), (seconds + 90) * 1000);
    engine.events.once('finished', (r: CaptureReport) => {
      clearTimeout(timer);
      resolve(r);
    });
    chrome.once('exit', (code) => reject(new Error(`Chrome exited early (code ${code})`)));
  });

  console.log(`\nProject: ${report.projectDir}`);
  console.log(`Camera:  ${report.cam.width}x${report.cam.height} at ${report.cam.fps.toFixed(1)} fps, ${report.cam.codec}`);
  console.log(`Mic:     ${report.mic.sampleRate} Hz, 16-bit WAV\n`);
  for (const check of report.checks) console.log(`  ${check.pass ? 'PASS' : 'FAIL'}  ${check.name}: ${check.detail}`);
  if (!report.pass && report.micClock.length) {
    console.log('\n   session s    mic clock s   mic audio s');
    for (const c of report.micClock) {
      const cols = [c.wallSec, c.audioClockSec, c.samplesSent / report.mic.sampleRate];
      console.log(`  ${cols.map((n) => n.toFixed(1).padStart(10)).join('   ')}`);
    }
  }
  console.log(report.pass ? '\nCapture test passed.' : '\nCapture test FAILED.');
  exitCode = report.pass ? 0 : 1;
} catch (err) {
  console.error(`\nCapture test FAILED: ${err instanceof Error ? err.message : err}`);
} finally {
  chrome.removeAllListeners('exit');
  chrome.kill();
  await engine.close();
  await fsp.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
}
process.exit(exitCode);
