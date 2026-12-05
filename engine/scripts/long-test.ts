/**
 * A long live session with nobody at the microphone, to see what one costs and whether it holds up.
 *
 *   pnpm long-test [--minutes 20] [--every 22] [--model gemini]
 *
 * A synthetic creator says a line every so often for the whole time; the cohost answers. At the end it
 * prints how the session went: replies, reconnections, what the memory desk did, and what the voice
 * service counted and probably charged, with the cost per hour that works out to.
 *
 * Needs the engine running (pnpm dev) and FAL_KEY. Makes real, billed calls for the whole length.
 * The cohost's memory table is put back as it was afterwards, so a made-up conversation is not
 * remembered as a real one.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import type { LiveEvent } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import '../src/env.js';
import { getPersona } from '../src/cohost/persona.js';
import { defaultPort, projectsDir } from '../src/config.js';
import { engineToken } from './engine-token.js';
import { speak } from '../src/voice/fal-tts.js';

const arg = (name: string, fallback: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > -1 ? (process.argv[at + 1] ?? fallback) : fallback;
};
const minutes = Number(arg('minutes', '20'));
const every = Number(arg('every', '22'));
const model = arg('model', 'gemini');

const SAID = [
  "Okay, we're live. First thing, I think pineapple on pizza is actually fine. Change my mind.",
  'No, listen. Hot dogs are sandwiches. Bread, meat, bread. That is a sandwich.',
  'Alright, new topic. Best superhero movie ever made. I say The Dark Knight.',
  "You're wrong about that, and you know it. Give me one real reason.",
  'Chat says cereal is a soup. Do you agree with chat, or with me?',
  'I had cold pizza for breakfast today. Judge me if you want.',
  'What was the first thing I said when we started today? Do you even remember?',
  'Okay, ranking time. Dogs, cats, or birds. Which one is the best pet?',
  'I think I could beat you at chess. Easily. Humans invented it.',
  'Somebody just asked if you ever sleep. Do you?',
  'Be honest. Which of my opinions today was the dumbest one?',
  'Fine. Final answer on the pizza thing. Have you changed your mind?',
  'I am going to get a coffee in a minute. What should I get?',
  'Tell me something I said earlier that you still disagree with.',
];

const CHUNK = (LIVE_SAMPLE_RATE / 10) * 2;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function line(text: string): Promise<Buffer> {
  const { url } = await speak(await getPersona('gremlin'), text);
  return spawnSync('ffmpeg', ['-v', 'error', '-i', url, '-f', 's16le', '-ac', '1', '-ar', String(LIVE_SAMPLE_RATE), '-'], { maxBuffer: 1 << 26 }).stdout;
}

console.log(`Making ${SAID.length} creator lines...`);
const lines: Buffer[] = [];
for (const text of SAID) {
  // The voice service refuses a line now and then; the session does not need every one.
  const pcm = await line(text).catch((err: unknown) => {
    console.log(`  skipped "${text.slice(0, 40)}...": ${err instanceof Error ? err.message.slice(0, 80) : err}`);
    return null;
  });
  if (pcm?.length) lines.push(pcm);
}
if (lines.length < 4) throw new Error('too few creator lines could be made');

// The made-up conversation must not become something the cohost really remembers.
const table = path.join(projectsDir, '_memory', 'gremlin.table.jsonl');
const before = fs.existsSync(table) ? fs.readFileSync(table) : null;
const usageLog = path.join(projectsDir, '_live-logs', 'usage.jsonl');
const usageBefore = fs.existsSync(usageLog) ? fs.readFileSync(usageLog, 'utf8').split('\n').filter(Boolean).length : 0;

const ws = new WebSocket(`ws://127.0.0.1:${defaultPort}/ws/live?${new URLSearchParams({ persona: 'gremlin', model, name: 'Joel', token: await engineToken(defaultPort) })}`);
const t0 = Date.now();
const at = () => `${String(Math.floor((Date.now() - t0) / 60000)).padStart(2)}:${String(Math.floor(((Date.now() - t0) % 60000) / 1000)).padStart(2, '0')}`;
let text = '';
let replies = 0;
let errors = 0;
ws.on('message', (data: Buffer, isBinary: boolean) => {
  if (isBinary) return;
  const ev = JSON.parse(data.toString()) as LiveEvent;
  if (ev.type === 'cohost-text') text += ev.delta;
  else if (ev.type === 'cohost-done') {
    replies += 1;
    console.log(`${at()} GREMLIN: ${text.slice(0, 150)}`);
    text = '';
  } else if (ev.type === 'you-text') console.log(`${at()} JOEL: ${ev.text.slice(0, 100)}`);
  else if (ev.type === 'error') {
    errors += 1;
    console.log(`${at()} ERROR: ${ev.message}`);
  }
});
let closedAt = 0;
ws.on('close', () => (closedAt = closedAt || Date.now()));
await new Promise((r) => ws.once('open', r));

const silence = Buffer.alloc(CHUNK);
const alive = () => ws.readyState === WebSocket.OPEN;
const quiet = async (sec: number) => {
  for (let i = 0; i < sec * 10 && alive(); i++) {
    ws.send(silence);
    await sleep(100);
  }
};
const play = async (pcm: Buffer) => {
  for (let i = 0; i < pcm.length && alive(); i += CHUNK) {
    ws.send(pcm.subarray(i, i + CHUNK));
    await sleep(100);
  }
};
await quiet(8);
for (let n = 0; alive() && Date.now() - t0 < minutes * 60_000; n++) {
  const pcm = lines[n % lines.length]!;
  await play(pcm);
  await quiet(Math.max(4, every - pcm.length / (LIVE_SAMPLE_RATE * 2)));
}
const lasted = ((closedAt || Date.now()) - t0) / 60_000;
if (alive()) ws.close();
await sleep(4000); // the engine writes its accounts as the session closes

// Put the memory table back, a moment later, in case the engine is still writing what it "learned".
await sleep(15_000);
if (before) fs.writeFileSync(table, before);
else if (fs.existsSync(table)) fs.rmSync(table);

const logs = fs.readdirSync(path.join(projectsDir, '_live-logs')).filter((f) => f.endsWith('.jsonl') && f !== 'usage.jsonl').sort();
const events = fs
  .readFileSync(path.join(projectsDir, '_live-logs', logs.at(-1)!), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l) as { type: string; what?: string; text?: string; usage?: Record<string, any> });
const count = (test: (e: (typeof events)[number]) => boolean) => events.filter(test).length;
const turns = events.filter((e) => e.type === 'usage-report').map((e) => e.usage!);
const textOf = (u: Record<string, any>) => (u.promptTokenCount ?? 0) - ((u.promptTokensDetails ?? []).find((d: any) => d.modality === 'AUDIO')?.tokenCount ?? 0);
const audioOf = (u: Record<string, any>) => (u.promptTokensDetails ?? []).find((d: any) => d.modality === 'AUDIO')?.tokenCount ?? 0;
const usage = fs.readFileSync(usageLog, 'utf8').split('\n').filter(Boolean).slice(usageBefore).map((l) => JSON.parse(l)).at(-1);

console.log(`\nLasted ${lasted.toFixed(1)} of ${minutes} minutes. ${replies} replies, ${errors} errors.`);
console.log(`Reconnections: ${count((e) => e.type === 'trace' && e.what === 'reconnected')}. Story-so-far notes: ${count((e) => e.type === 'memory-summary')}. Memories whispered: ${count((e) => e.type === 'memory')}.`);
if (turns.length) {
  const pick = (i: number) => turns[Math.min(turns.length - 1, Math.floor(turns.length * i))]!;
  console.log(`Read per turn (text + audio tokens): at the start ${textOf(turns[0]!)} + ${audioOf(turns[0]!)}; a quarter in ${textOf(pick(0.25))} + ${audioOf(pick(0.25))}; half way ${textOf(pick(0.5))} + ${audioOf(pick(0.5))}; at the end ${textOf(turns.at(-1)!)} + ${audioOf(turns.at(-1)!)}. Largest: ${Math.max(...turns.map((u) => u.promptTokenCount ?? 0))}.`);
}
// (Calls of unknown cost are said with the figure: it is then only what is known, never the whole bill.)
const unknownCalls = usage && typeof usage.unknownCalls === 'number' && usage.unknownCalls > 0 ? ` + ${usage.unknownCalls} calls of unknown cost` : '';
if (usage) console.log(`Counted: ${JSON.stringify(usage.tokens)}. Probably cost $${usage.cost.usd.toFixed(3)}${unknownCalls} (${usage.cost.from}), which is $${((usage.cost.usd / usage.sessionSec) * 3600).toFixed(2)}${unknownCalls ? ' (known calls only)' : ''} an hour at ${Math.round((replies / usage.sessionSec) * 3600)} replies an hour.`);
for (const e of events.filter((x) => x.type === 'memory-summary')) console.log(`Story so far: ${e.text}`);
process.exit(0);
