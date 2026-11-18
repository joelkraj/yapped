/**
 * Can the live voice model see? A probe, not a test.
 *
 *   npx tsx scripts/vision-probe.ts <picture.jpg> [<another.jpg>]
 *
 * It opens a live session, sends each picture the way a camera frame would be sent (a still, as
 * `realtimeInput.video`), asks out loud what is in front of the camera, and prints what the model
 * says and what the session cost in tokens. Makes a few cents of real calls.
 */
import fs from 'node:fs';
import WebSocket from 'ws';
import '../src/env.js';
import { geminiKey } from '../src/live/gemini-live.js';

const pictures = process.argv.slice(2);
if (!pictures.length) throw new Error('Give one or two JPEG files.');
const MODEL = process.env.PROBE_MODEL ?? 'gemini-3.8-live';
const URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const ws = new WebSocket(`${URL}?key=${encodeURIComponent(geminiKey()!)}`);
const t0 = Date.now();
const at = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(5);
const send = (message: Record<string, unknown>) => ws.send(JSON.stringify(message));
let said = '';
let step = 0;

ws.on('open', () =>
  send({
    setup: {
      model: `models/${MODEL}`,
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { languageCode: 'en-US', voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Fenrir' } } } },
      systemInstruction: { parts: [{ text: 'You are on a video call with a friend. You can see them through their camera, as a still every few seconds. Messages starting "PRODUCER:" are from the producer: never read them aloud, just act on them. Short lines.' }] },
      outputAudioTranscription: {},
      realtimeInputConfig: { activityHandling: 'NO_INTERRUPTION' },
    },
  }),
);

const next = () => {
  if (step >= pictures.length) {
    console.log(`${at()}  done`);
    ws.close();
    return process.exit(0);
  }
  const file = pictures[step++]!;
  const data = fs.readFileSync(file);
  console.log(`${at()}  > frame: ${file} (${Math.round(data.length / 1024)} KB)`);
  send({ realtimeInput: { video: { data: data.toString('base64'), mimeType: 'image/jpeg' } } });
  setTimeout(() => {
    console.log(`${at()}  > asked what it sees`);
    send({ realtimeInput: { text: 'PRODUCER: Say what is in front of the camera right now, in one plain sentence, as exactly as you can.' } });
  }, 1200);
  setTimeout(next, 11_000);
};

ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString()) as Record<string, any>;
  if (msg.setupComplete) {
    console.log(`${at()}  setup accepted (${MODEL})`);
    return next();
  }
  if (msg.usageMetadata) console.log(`${at()}  tokens: ${JSON.stringify(msg.usageMetadata.promptTokensDetails ?? msg.usageMetadata)}`);
  const content = msg.serverContent;
  if (!content) return;
  if (typeof content.outputTranscription?.text === 'string') said += content.outputTranscription.text;
  if (content.turnComplete) {
    console.log(`${at()}  said: "${said.trim()}"`);
    said = '';
  }
});
ws.on('close', (code, reason) => {
  console.log(`${at()}  closed ${code} ${reason.toString().slice(0, 300)}`);
  process.exit(0);
});
ws.on('error', (err) => console.log(`${at()}  error ${err.message}`));
