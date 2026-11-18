/**
 * Does a cohost that has been allowed to see, see? End to end through the engine, without a camera.
 *
 *   YAPPED_PORT=4750 npx tsx scripts/sees-test.ts <picture.jpg>
 *
 * Opens an open-talk session with sight on, sends the picture as the studio would send a still from
 * the camera, then types a question about what is in view and prints the answer. Then the same with
 * sight off, where the still must not reach it. Makes a few cents of real calls. No memory is kept.
 */
import fs from 'node:fs';
import WebSocket from 'ws';
import type { LiveEvent } from '@yapped/shared';
import { defaultPort } from '../src/config.js';
import { engineToken } from './engine-token.js';

const picture = process.argv[2];
if (!picture) throw new Error('Give a JPEG file.');
const jpeg = fs.readFileSync(picture).toString('base64');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function ask(sees: boolean): Promise<string> {
  const ws = new WebSocket(`ws://127.0.0.1:${defaultPort}/ws/live?${new URLSearchParams({ persona: 'gremlin', model: 'gemini', memory: 'off', ...(sees ? { sees: 'on' } : {}), token: await engineToken(defaultPort) })}`);
  let line = '';
  const lines: string[] = [];
  let ready = false;
  ws.on('message', (data: Buffer, isBinary: boolean) => {
    if (isBinary) return;
    const event = JSON.parse(data.toString()) as LiveEvent;
    if (event.type === 'ready') ready = true;
    if (event.type === 'cohost-text') line += event.delta;
    if (event.type === 'cohost-done') {
      if (line.trim()) lines.push(line.trim());
      line = '';
    }
    if (event.type === 'error') lines.push(`(error: ${event.message})`);
  });
  await new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });
  for (let i = 0; i < 50 && !ready; i++) await sleep(200);
  ws.send(JSON.stringify({ type: 'frame', jpeg }));
  await sleep(1500);
  ws.send(JSON.stringify({ type: 'text', text: 'Quick one: what am I holding up to the camera right now? Just say what it is.' }));
  await sleep(9000);
  ws.close();
  return lines.join(' | ');
}

console.log(`with sight on:  ${await ask(true)}`);
console.log(`with sight off: ${await ask(false)}`);
process.exit(0);
