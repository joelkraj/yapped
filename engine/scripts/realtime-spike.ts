// Risk test: can we hold a realtime speech-to-speech session with Grok Voice
// through fal, as the persona, and how fast does the first audio arrive?
// Makes real, billed calls. Usage: pnpm --filter @yapped/engine realtime-spike
import fs from 'node:fs';
import path from 'node:path';
import { fal } from '@fal-ai/client';
import { repoRoot } from '../src/config.js';
import { env } from '../src/env.js';
import { buildSystemPrompt, getPersona } from '../src/cohost/persona.js';

const key = env('FAL_KEY');
if (!key) throw new Error('FAL_KEY is not set');
fal.config({ credentials: key });

const persona = await getPersona('gremlin');
const instructions =
  buildSystemPrompt(persona, 'A Marvel blind ranking. Slots 1 to 8, 1 is most powerful. Nothing is placed yet.') +
  '\n\nYOU ARE SPEAKING OUT LOUD. Ignore the bracket format above: never say an emotion tag, just sound like it. Two sentences at most.';

const lines = [
  "Okay, first up is Hawkeye. I'm putting him at number 3. Honestly he's underrated.",
  "Come on, the guy has never missed a shot. That's a top-three skill.",
];

const t0 = Date.now();
const log = (s: string) => console.log(`${String(Date.now() - t0).padStart(6)} ms  ${s}`);
const seen = new Map<string, number>();
const pcm: Buffer[] = [];
let turn = -1;
let sentAt = 0;
let firstAudioAt = 0;
let transcript = '';
const firstAudio: number[] = [];
let done!: () => void;
const finished = new Promise<void>((r) => (done = r));

const sendLine = () => {
  turn += 1;
  const line = lines[turn];
  if (!line) return done();
  log(`YOU: ${line}`);
  conn.send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: line }] } });
  conn.send({ type: 'response.create' });
  sentAt = Date.now();
  firstAudioAt = 0;
  transcript = '';
};

const conn = fal.realtime.connect<any, any>('xai/grok-voice/realtime', {
  throttleInterval: 0,
  onError: (e) => { log(`ERROR ${JSON.stringify(e).slice(0, 500)}`); done(); },
  onResult: (ev) => {
    const type = String(ev?.type);
    if (!seen.has(type)) log(`first ${type}: ${JSON.stringify(ev, (k, v) => (typeof v === 'string' && v.length > 200 ? `<${v.length} chars>` : v)).slice(0, 700)}`);
    seen.set(type, (seen.get(type) ?? 0) + 1);
    if (type === 'session.updated') sendLine();
    else if (type === 'response.output_audio.delta' || type === 'response.audio.delta') {
      if (!firstAudioAt) { firstAudioAt = Date.now(); firstAudio.push(firstAudioAt - sentAt); log(`first audio after ${firstAudioAt - sentAt} ms`); }
      pcm.push(Buffer.from(ev.delta, 'base64'));
    } else if (type.endsWith('audio_transcript.delta')) transcript += ev.delta ?? '';
    else if (type === 'response.done') { log(`COHOST: ${transcript}`); sendLine(); }
    else if (type === 'error') log(`error event ${JSON.stringify(ev).slice(0, 500)}`);
  },
});

conn.send({
  type: 'session.update',
  session: {
    instructions,
    voice: 'rex',
    turn_detection: null,
    audio: { input: { format: { type: 'audio/pcm', rate: 24000 } }, output: { format: { type: 'audio/pcm', rate: 24000 } } },
  },
});

await Promise.race([finished, new Promise((r) => setTimeout(r, 60_000))]);
conn.close();

const data = Buffer.concat(pcm);
const header = Buffer.alloc(44);
header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVEfmt ', 8);
header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
header.writeUInt32LE(24000, 24); header.writeUInt32LE(48000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
header.write('data', 36); header.writeUInt32LE(data.length, 40);
const out = path.join(repoRoot, 'lab', 'runs', 'realtime-spike.wav');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, Buffer.concat([header, data]));
console.log(`\nevents: ${[...seen].map(([k, n]) => `${k}×${n}`).join(', ')}`);
console.log(`first audio per turn: ${firstAudio.join(', ')} ms; audio ${(data.length / 48000).toFixed(1)} s -> ${out}`);
process.exit(0);
