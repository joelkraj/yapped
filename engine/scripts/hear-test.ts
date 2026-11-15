// Does the producer hear spoken bids? Starts an auction, SPEAKS the creator's
// moves into it as audio (synthesised, no microphone), and checks the board
// follows: a bid said aloud lands as that bid, and "Okay, pass." gives the
// item up. Needs the engine running (pnpm dev) and FAL_KEY (for the speech).
// Makes real, billed calls.
//   pnpm --filter @yapped/engine hear-test            (Gemini)
//   pnpm --filter @yapped/engine hear-test grok
import { spawnSync } from 'node:child_process';
import WebSocket from 'ws';
import type { AuctionState, LiveEvent } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { getPersona } from '../src/cohost/persona.js';
import { defaultPort } from '../src/config.js';
import { speak } from '../src/voice/fal-tts.js';
import { engineToken } from './engine-token.js';

const model = process.argv[2] ?? 'gemini';
const CHUNK = (LIVE_SAMPLE_RATE / 10) * 2;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function voiced(text: string): Promise<Buffer> {
  const { url } = await speak(await getPersona('gremlin'), text);
  const out = spawnSync('ffmpeg', ['-v', 'error', '-i', url, '-f', 's16le', '-ac', '1', '-ar', String(LIVE_SAMPLE_RATE), '-'], { maxBuffer: 1 << 26 });
  if (out.status !== 0 || !out.stdout.length) throw new Error(`could not decode "${text}"`);
  return out.stdout;
}
console.log(`Synthesising the creator's lines, then playing an auction on ${model}…`);
const SAID = ['Two.', 'Six.', 'Okay, pass.', 'Nine.', "I'll go four."] as const;
const audio = Object.fromEntries(await Promise.all(SAID.map(async (line) => [line, await voiced(line)] as const)));

const ws = new WebSocket(`ws://127.0.0.1:${defaultPort}/ws/live?${new URLSearchParams({ persona: 'gremlin', deck: 'marvel-team', model, memory: 'off', pace: '60', token: await engineToken(defaultPort) })}`);
const t0 = Date.now();
const log = (s: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${s}`);
let state: AuctionState | null = null;
let heard = '';
let cohost = '';
ws.on('message', (data: Buffer, isBinary: boolean) => {
  if (isBinary) return;
  const ev = JSON.parse(data.toString()) as LiveEvent;
  if (ev.type === 'game') state = ev.state.format === 'blind-auction' ? ev.state : state;
  else if (ev.type === 'producer') log(`PRODUCER: ${ev.text}`);
  else if (ev.type === 'you-text') heard = ev.text;
  else if (ev.type === 'cohost-text') cohost += ev.delta;
  else if (ev.type === 'cohost-done') {
    log(`GREMLIN: ${cohost}`);
    cohost = '';
  } else if (ev.type === 'error') log(`ERROR ${ev.message}`);
});
await new Promise((resolve, reject) => {
  ws.once('open', resolve);
  ws.once('error', reject);
});

/** Speak a line into the session at the speed a microphone would, with silence after it. */
async function say(line: (typeof SAID)[number]) {
  heard = '';
  log(`YOU (spoken): ${line}`);
  const all = Buffer.concat([audio[line]!, Buffer.alloc(18 * CHUNK)]);
  const start = Date.now();
  for (let i = 0, n = 0; i < all.length; i += CHUNK, n++) {
    ws.send(all.subarray(i, i + CHUNK));
    const wait = start + (n + 1) * 100 - Date.now();
    if (wait > 0) await sleep(wait);
  }
}
const until = async (test: (s: AuctionState) => boolean, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (state && test(state)) return true;
  return false;
};

const checks: [string, boolean, string][] = [];
const bidding = await until((s) => s.phase === 'bidding', 25_000);
checks.push(['The first item came up', bidding, '']);
if (bidding) {
  // 1. A spoken bid has to land on the board as that bid.
  const before = state!.highBid?.amount ?? 0;
  const first = before >= 2 ? 'Six.' : 'Two.';
  await say(first);
  const amount = first === 'Six.' ? 6 : 2;
  const landed = await until((s) => s.highBid?.by === 'creator' ? s.highBid.amount === amount : s.players.creator.lineup.some((slot) => slot.price === amount) || (s.highBid?.by === 'cohost' && s.highBid.amount > amount), 9000);
  checks.push([`"${first}" said aloud was taken as a $${amount} bid`, landed, `the written transcript said: "${heard}"`]);

  // 2. When the cohost holds the bid, "Okay, pass." has to give the item up.
  const item = state!.itemNumber;
  if (await until((s) => s.itemNumber === item && s.phase === 'bidding' && s.highBid?.by === 'cohost', 12_000)) {
    await say('Okay, pass.');
    const sold = await until((s) => s.itemNumber > item || (s.itemNumber === item && s.phase === 'sold'), 9000);
    checks.push(['"Okay, pass." said aloud gave the item up', sold && state!.players.cohost.lineup.length > 0, `the written transcript said: "${heard}"`]);
  } else checks.push(['"Okay, pass." said aloud gave the item up', false, 'the cohost never took the bid, so this could not be tried']);
}
ws.close();
console.log('');
let ok = true;
for (const [name, pass, detail] of checks) {
  ok &&= pass;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
process.exit(ok ? 0 : 1);
