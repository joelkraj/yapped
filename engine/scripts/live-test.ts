// End-to-end test of the live conversation path without a microphone:
// synthesises two spoken creator lines, plays them into the engine's
// /ws/live socket in real time, and checks the cohost hears, answers and
// stops when talked over. Needs the engine running (pnpm dev) and FAL_KEY.
// Makes real, billed calls. Usage: pnpm --filter @yapped/engine live-test
import { spawnSync } from 'node:child_process';
import WebSocket from 'ws';
import type { LiveEvent } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { getPersona } from '../src/cohost/persona.js';
import { defaultPort } from '../src/config.js';
import { engineToken } from './engine-token.js';
import { speak } from '../src/voice/fal-tts.js';

const CHUNK = (LIVE_SAMPLE_RATE / 10) * 2; // 100 ms of 16-bit mono
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function creatorLine(text: string): Promise<Buffer> {
  // Any voice will do for the creator; reuse the persona's text-to-speech voice.
  const { url } = await speak(await getPersona('gremlin'), text);
  const out = spawnSync('ffmpeg', ['-v', 'error', '-i', url, '-f', 's16le', '-ac', '1', '-ar', String(LIVE_SAMPLE_RATE), '-'], { maxBuffer: 1 << 26 });
  if (out.status !== 0 || out.stdout.length === 0) throw new Error(`ffmpeg could not decode the line: ${out.stderr}`);
  return out.stdout;
}

console.log('Synthesising the creator lines...');
const [first, second] = await Promise.all([
  creatorLine("Okay, first up is Hawkeye. I'm putting him at number three. Honestly, he's underrated."),
  creatorLine('No, no, stop. Hold on. You are completely wrong about that.'),
]);

const setup = 'A Marvel blind ranking. Slots 1 to 8, 1 is most powerful. Nothing is placed yet.';
const ws = new WebSocket(`ws://127.0.0.1:${defaultPort}/ws/live?${new URLSearchParams({ persona: 'gremlin', setup, token: await engineToken(defaultPort) })}`);
const t0 = Date.now();
const log = (s: string) => console.log(`${String(Date.now() - t0).padStart(6)} ms  ${s}`);

const seen: LiveEvent['type'][] = [];
const latencies: number[] = [];
let audioBytes = 0;
let lastAudioAt = 0;
let cohostText = '';
let interruptedAt = 0;
let audioAfterInterrupt = 0;
const waiters: { type: LiveEvent['type']; resolve: () => void }[] = [];
const until = (type: LiveEvent['type'], timeoutMs: number) =>
  Promise.race([
    new Promise<boolean>((resolve) => waiters.push({ type, resolve: () => resolve(true) })),
    sleep(timeoutMs).then(() => false),
  ]);

ws.on('message', (data: Buffer, isBinary: boolean) => {
  if (isBinary) {
    audioBytes += data.length;
    lastAudioAt = Date.now();
    if (interruptedAt && Date.now() - interruptedAt > 500) audioAfterInterrupt += data.length;
    return;
  }
  const ev = JSON.parse(data.toString()) as LiveEvent;
  seen.push(ev.type);
  if (ev.type === 'cohost-text') cohostText += ev.delta;
  else if (ev.type === 'cohost-start') {
    if (ev.latencyMs !== null) latencies.push(ev.latencyMs);
    log(`cohost starts speaking (${ev.latencyMs ?? '?'} ms after you stopped)`);
  } else if (ev.type === 'cohost-done') {
    log(`COHOST: ${cohostText}`);
    cohostText = '';
  } else if (ev.type === 'you-text') log(`YOU (as heard): ${ev.text}`);
  else log(JSON.stringify(ev));
  for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i]!.type === ev.type) waiters.splice(i, 1)[0]!.resolve();
});

/** Send audio at the speed a real mic would, padded with silence so the model hears the turn end. */
async function play(pcm: Buffer, trailingSilenceMs: number) {
  const all = Buffer.concat([pcm, Buffer.alloc((trailingSilenceMs / 100) * CHUNK)]);
  const start = Date.now();
  for (let i = 0, n = 0; i < all.length; i += CHUNK, n++) {
    ws.send(all.subarray(i, i + CHUNK));
    const wait = start + (n + 1) * 100 - Date.now();
    if (wait > 0) await sleep(wait);
  }
}

await new Promise((resolve, reject) => {
  ws.once('open', resolve);
  ws.once('error', reject);
});
const ready = await until('ready', 15_000);
const checks: [string, boolean, string][] = [['Session became ready', ready, '']];

if (ready) {
  log('playing creator line 1');
  const firstReply = until('cohost-start', 20_000);
  await play(first, 1500);
  const answered = await firstReply;
  checks.push(['Cohost answered a spoken line', answered, latencies.length ? `${latencies[0]} ms after the line ended` : '']);
  checks.push(['Heard what the creator said', seen.includes('you-text'), '']);

  if (answered) {
    // Talk over the cohost about a second into its reply.
    await sleep(1000);
    log('interrupting with creator line 2');
    const heardInterrupt = until('you-start', 8_000);
    const playing = play(second, 1500);
    const noticed = await heardInterrupt;
    interruptedAt = Date.now();
    const secondReply = until('cohost-start', 20_000);
    await playing;
    checks.push(['Noticed the creator talking over it', noticed, '']);
    checks.push(['Answered the interruption', await secondReply, latencies.length > 1 ? `${latencies[1]} ms after the line ended` : '']);
    await until('cohost-done', 20_000);
    while (Date.now() - lastAudioAt < 800) await sleep(200);
  }
}
ws.close();

console.log(`\nCohost audio received: ${(audioBytes / (LIVE_SAMPLE_RATE * 2)).toFixed(1)} s`);
let ok = true;
for (const [name, pass, detail] of checks) {
  ok &&= pass;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
process.exit(ok ? 0 : 1);
