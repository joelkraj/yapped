/**
 * Play a real recorded session's microphone back into a new live session, to hear how the cohost and
 * the game cope with the creator's actual voice: their pace, their mumbling, the room.
 *
 *   pnpm replay-test <sessionId> [--model gemini] [--from 0] [--to 999]
 *
 * The creator's side is the recording, second for second; the cohost's side is live, so the two drift
 * apart as a conversation (the recorded creator is answering lines that are not being said). What it
 * shows is what matters before a real session: what the voice service hears next to what the
 * producer's own ears hear, whether a spoken move lands, and what the cohost says back.
 *
 * Needs the engine running (pnpm dev). Makes real, billed calls for the length of the recording.
 * The session is a test: nothing is remembered, cut or posted.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import type { GameState, LiveEvent } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import '../src/env.js';
import { defaultPort, projectsDir } from '../src/config.js';
import { engineToken } from './engine-token.js';

const arg = (name: string, fallback: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > -1 ? (process.argv[at + 1] ?? fallback) : fallback;
};
const sessionId = process.argv[2];
if (!sessionId || sessionId.startsWith('--')) throw new Error('Which session? pnpm replay-test <sessionId>');
const dir = path.join(projectsDir, sessionId);
const mic = path.join(dir, 'tracks', 'creator-mic.wav');
if (!fs.existsSync(mic)) throw new Error(`No microphone recording at ${mic}`);
const deckFile = fs.existsSync(path.join(dir, 'deck')) ? fs.readdirSync(path.join(dir, 'deck')).find((name) => name.endsWith('.json')) : undefined;
const deckId = deckFile ? ((JSON.parse(fs.readFileSync(path.join(dir, 'deck', deckFile), 'utf8')) as { id?: string }).id ?? deckFile.replace(/\.json$/, '')) : '';
// The items of the recorded game, in the order they came up: the replay deals them the same way, so
// what the creator says on the recording is about the item on the table.
const deckItems = deckFile ? ((JSON.parse(fs.readFileSync(path.join(dir, 'deck', deckFile), 'utf8')) as { items?: { id: string; name: string }[] }).items ?? []) : [];
const eventsFile = path.join(dir, 'events', 'session.jsonl');
const played: string[] = [];
if (fs.existsSync(eventsFile)) {
  for (const line of fs.readFileSync(eventsFile, 'utf8').split('\n').filter(Boolean)) {
    const event = JSON.parse(line) as { type?: string; item?: string | { name?: string }; current?: { name?: string } | null };
    const name = typeof event.item === 'string' ? event.item : (event.item?.name ?? event.current?.name);
    const id = event.type === 'game' && name ? deckItems.find((item) => item.name === name)?.id : undefined;
    if (id && !played.includes(id)) played.push(id);
  }
}
if (deckId) console.log(played.length ? `Dealing the ${played.length} recorded items in their order.` : 'No recorded item order found: the items will be shuffled, and the recorded talk will not be about them.');
const model = arg('model', 'gemini');
const from = Number(arg('from', '0'));
const to = Number(arg('to', '999999'));

const pcm = spawnSync('ffmpeg', ['-v', 'error', '-ss', String(from), '-i', mic, ...(to < 999999 ? ['-t', String(to - from)] : []), '-f', 's16le', '-ac', '1', '-ar', String(LIVE_SAMPLE_RATE), '-'], { maxBuffer: 1 << 28 }).stdout;
if (!pcm.length) throw new Error('ffmpeg could not read the recording');
const seconds = pcm.length / (LIVE_SAMPLE_RATE * 2);
console.log(`Replaying ${seconds.toFixed(0)} s of ${sessionId}${deckId ? ` into a game of ${deckId}` : ' in open talk'} on ${model}.`);

const ws = new WebSocket(`ws://127.0.0.1:${defaultPort}/ws/live?${new URLSearchParams({ persona: 'gremlin', ...(deckId ? { deck: deckId } : {}), ...(played.length ? { order: played.join(',') } : {}), model, memory: 'off', name: 'Joel', ...(process.env.REPLAY_MURMURS === 'on' ? { murmurs: 'on' } : {}), token: await engineToken(defaultPort) })}`);
const t0 = Date.now();
const log = (s: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}  ${s}`);
let cohost = '';
let you = '';
let board = '';
const flushYou = () => {
  if (you) log(`SERVICE HEARD: ${you}`);
  you = '';
};
ws.on('message', (data: Buffer, isBinary: boolean) => {
  if (isBinary) return;
  const ev = JSON.parse(data.toString()) as LiveEvent;
  if (ev.type === 'you-text') you = ev.text;
  else if (ev.type === 'you-stop') flushYou();
  else if (ev.type === 'cohost-start') flushYou();
  else if (ev.type === 'cohost-text') cohost += ev.delta;
  else if (ev.type === 'cohost-done') {
    log(`GREMLIN: ${cohost.trim()}`);
    cohost = '';
  } else if (ev.type === 'reader') log(`READER: ${ev.text}`);
  else if (ev.type === 'producer') log(`ON SCREEN: ${ev.text}`);
  else if (ev.type === 'error') log(`ERROR: ${ev.message}`);
  else if (ev.type === 'game') {
    const s = ev.state as GameState & { phase?: string; highBid?: { by: string; amount: number } | null; placed?: Record<string, number | null>; current?: { name: string } | null; item?: { name: string } | null };
    const now = `${s.phase}${s.highBid ? ` high bid $${s.highBid.amount} by ${s.highBid.by}` : ''}${s.placed ? ` placed you:${s.placed.creator ?? '-'} gremlin:${s.placed.cohost ?? '-'}` : ''}`;
    if (now !== board) log(`   board: ${now}`);
    board = now;
  }
});
await new Promise((resolve, reject) => {
  ws.once('open', resolve);
  ws.once('error', reject);
});

const CHUNK = (LIVE_SAMPLE_RATE / 10) * 2;
const started = Date.now();
for (let i = 0, n = 0; i < pcm.length && ws.readyState === WebSocket.OPEN; i += CHUNK, n++) {
  ws.send(pcm.subarray(i, i + CHUNK));
  const wait = started + (n + 1) * 100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}
await new Promise((r) => setTimeout(r, 4000));
ws.close();
await new Promise((r) => setTimeout(r, 1500));
// This session's log: the biggest one written since it began. (Going by the newest name picked up a
// two-second session someone else opened while the replay was running.)
const logsDir = path.join(projectsDir, '_live-logs');
const logs = fs
  .readdirSync(logsDir)
  .filter((f) => f.endsWith('.jsonl') && f !== 'usage.jsonl' && fs.statSync(path.join(logsDir, f)).mtimeMs >= t0)
  .sort((a, b) => fs.statSync(path.join(logsDir, a)).size - fs.statSync(path.join(logsDir, b)).size);
// An engine started with its own YAPPED_PROJECTS keeps its logs there, not here.
if (!logs.length) {
  console.log(`
No log of this session in ${logsDir}: the engine on port ${defaultPort} keeps its logs in its own projects folder.`);
  process.exit(0);
}
const events = fs
  .readFileSync(path.join(projectsDir, '_live-logs', logs.at(-1)!), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l) as { t: number; type: string; what?: string; text?: string });
console.log('\nWhat the producer\'s own ears heard:');
for (const e of events.filter((e) => e.type === 'ears-heard')) console.log(`${String(e.t).padStart(6)}  ${e.text}`);
console.log('\nWhat the voice service did that is worth a look:');
for (const e of events.filter((e) => e.type === 'trace' && /dropped|swallowed|never|did not hear|cut off|same move|after speaking|reconnect|moved on|said nothing|gave up|for the room/.test(e.what ?? ''))) console.log(`${String(e.t).padStart(6)}  ${e.what}`);
console.log(`\nFull log: ${path.join(projectsDir, '_live-logs', logs.at(-1)!)}`);
process.exit(0);
