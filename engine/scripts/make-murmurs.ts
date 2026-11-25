/**
 * Records the small sounds a cohost makes while the creator is talking ("mm", a short laugh, a scoff),
 * in its own live voice, and keeps them with its persona (`personas/<id>-sounds/`).
 *
 *   npx tsx scripts/make-murmurs.ts [persona] [voice] [names]
 *
 * The live voice service does not listen and speak at once, so the cohost cannot make these as it
 * listens. They are made here, once, by asking the same voice for each sound, and the producer plays
 * one now and then under the creator's sentence. A sound that comes out too long, or as words, is
 * asked for again (three tries) and left out if it never comes right. Makes a few cents of real calls.
 *
 * These are Gemini Live's (the voice that hears the room). A chain voice makes its own in its own voice
 * when a session starts (see chain-voice.ts), and never plays these. `names` (comma separated, as in
 * SOUNDS below) makes only those: `no,ohh,what` are the three added on 2026-11-25, for when the creator
 * runs down a thing of the cohost's and for news, and the six before them need not be made again.
 * "ha" is kept for the record and never played: the creator's rule is no recorded laugh.
 */
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import '../src/env.js';
import { repoRoot } from '../src/config.js';
import { geminiKey } from '../src/live/gemini-live.js';

const persona = process.argv[2] ?? 'gremlin';
const voice = process.argv[3] ?? 'Fenrir';
const MODEL = process.env.PROBE_MODEL ?? 'gemini-3.8-live';
const URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

/** The sounds, by what they are for, and how each is asked for. */
const SOUNDS: [string, string][] = [
  ['mm', 'a short, low "mm", the sound of following what someone is saying'],
  ['mhm', 'a short "mhm", agreeing without interrupting'],
  ['hm', 'a short, doubtful "hm", not convinced'],
  ['ha', 'one short laugh, a single "ha", amused'],
  ['pff', 'a short scoff, a "pff" through the lips, unimpressed'],
  ['oh', 'a short, surprised "oh?"'],
  ['no', 'a short "No!", protesting, the way a friend objects when you run down something of theirs'],
  ['ohh', 'a short "Oh!", the sound of something landing that you did not expect'],
  ['what', 'a short, surprised "What?", as news lands'],
];
/** Only these, when named on the command line. */
const only = (process.argv[4] ?? '').split(',').map((name) => name.trim()).filter(Boolean);
if (only.length) SOUNDS.splice(0, SOUNDS.length, ...SOUNDS.filter(([name]) => only.includes(name)));

const out = path.join(repoRoot, 'personas', `${persona}-sounds`);
fs.mkdirSync(out, { recursive: true });
const BYTES_PER_MS = (LIVE_SAMPLE_RATE * 2) / 1000;

/** Cut the silence off both ends, leaving a few milliseconds of room. */
function trim(pcm: Buffer): Buffer {
  const loud = (i: number) => Math.abs(pcm.readInt16LE(i)) > 500;
  let from = 0;
  let to = pcm.length - 2;
  while (from < to && !loud(from)) from += 2;
  while (to > from && !loud(to)) to -= 2;
  const pad = Math.round(20 * BYTES_PER_MS);
  return pcm.subarray(Math.max(0, from - pad), Math.min(pcm.length, to + pad));
}

const ws = new WebSocket(`${URL}?key=${encodeURIComponent(geminiKey()!)}`);
const send = (message: Record<string, unknown>) => ws.send(JSON.stringify(message));
let chunks: Buffer[] = [];
let said = '';
let step = 0;
let tries = 0;
const kept: Record<string, { ms: number; heardAs: string }> = {};

const ask = () => {
  if (step >= SOUNDS.length) {
    // (Made a few at a time, the ones made before stay in the list.)
    const before = (() => {
      try {
        return (JSON.parse(fs.readFileSync(path.join(out, 'sounds.json'), 'utf8')) as { sounds?: typeof kept }).sounds ?? {};
      } catch {
        return {};
      }
    })();
    fs.writeFileSync(path.join(out, 'sounds.json'), JSON.stringify({ voice, rate: LIVE_SAMPLE_RATE, sounds: { ...before, ...kept } }, null, 2));
    console.log(`kept ${Object.keys(kept).length} of ${SOUNDS.length} in ${out}`);
    ws.close();
    return process.exit(0);
  }
  chunks = [];
  said = '';
  send({ realtimeInput: { text: `PRODUCER: Make this sound now, once, and nothing else, no words before or after it: ${SOUNDS[step]![1]}.` } });
};

ws.on('open', () =>
  send({
    setup: {
      model: `models/${MODEL}`,
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { languageCode: 'en-US', voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
      systemInstruction: { parts: [{ text: 'You are on a call with a friend who is in the middle of telling you something. You are listening. When the producer names a sound, you make exactly that sound, once, the way a person does while listening: short, real, not acted, and not a word. Nothing before it and nothing after it. Messages starting "PRODUCER:" are from the producer: never read them aloud.' }] },
      outputAudioTranscription: {},
      realtimeInputConfig: { activityHandling: 'NO_INTERRUPTION' },
    },
  }),
);

ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString()) as Record<string, any>;
  if (msg.setupComplete) return ask();
  const content = msg.serverContent;
  if (!content) return;
  for (const part of content.modelTurn?.parts ?? []) if (part.inlineData?.data) chunks.push(Buffer.from(part.inlineData.data, 'base64'));
  if (typeof content.outputTranscription?.text === 'string') said += content.outputTranscription.text;
  if (!content.turnComplete) return;
  const [name] = SOUNDS[step]!;
  const pcm = trim(Buffer.concat(chunks));
  const ms = Math.round(pcm.length / BYTES_PER_MS);
  const words = said.trim().split(/\s+/).filter(Boolean).length;
  // A sound, not a sentence: under a second and a bit, and at most two "words" as it was written down.
  const good = ms >= 120 && ms <= 1300 && words <= 2;
  console.log(`${name}: ${ms} ms, written down as "${said.trim()}"${good ? '' : '  (not kept)'}`);
  if (good) {
    fs.writeFileSync(path.join(out, `${name}.pcm`), pcm);
    kept[name] = { ms, heardAs: said.trim() };
  }
  if (good || ++tries >= 3) {
    step += 1;
    tries = 0;
  }
  setTimeout(ask, 600);
});
ws.on('close', (code, reason) => {
  console.log(`closed ${code} ${reason.toString().slice(0, 200)}`);
  process.exit(0);
});
ws.on('error', (err) => console.log(`error ${err.message}`));
