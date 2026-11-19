/**
 * Which way of asking gets a real laugh out of the live voice? Asks the same voice to react to the same
 * funny lines under several instructions for how to laugh, and keeps each reply as a wav to be listened to.
 *
 *   npx tsx scripts/laugh-probe.ts <out folder> [voice]
 *
 * Makes a few cents of real calls. The judging is done by ear, or by lab/research/ears/judge.py.
 */
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import '../src/env.js';
import { geminiKey } from '../src/live/gemini-live.js';

const out = process.argv[2] ?? 'laughs';
const voice = process.argv[3] ?? 'Fenrir';
const MODEL = process.env.PROBE_MODEL ?? 'gemini-3.8-live';
const URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const BASE = 'You are Gremlin, on a voice call with your best friend, playing a party game. You talk like a person on a mic: short, loose, four to eight words. Your friend is funny and you find them funny. ';
const WAYS: Record<string, string> = {
  written: 'When they say something funny you laugh out loud first: "Hahaha", "Ha!", and then a few words.',
  acted: 'When they say something funny you crack up for real before you can speak: an actual burst of laughter from the chest, breathy and uneven, the kind that makes it hard to get the next words out. It is a sound you make, not a word: never pronounce the syllables "ha ha". Then a few words, still half laughing.',
  through: 'When they say something funny you say your few words WHILE laughing: your voice shakes and breaks with it, you run out of breath, a snort gets out. No separate "ha ha": the laugh is in how the words come out.',
  wheeze: 'When they say something funny you lose it: a wheezing, breathless laugh, like someone who cannot get air in, for a second or two, and then you get two or three words out. Never say "ha", "haha" or "hehe" as words.',
  tag: 'When they say something funny, start your reply with [laughing] and deliver it as real audible laughter, not as a word, then a few words.',
};
const JOKES = ['Johnny Klebitz would absolutely lose a fight to a pigeon with a grudge.', "That fog machine has seen more drama than my ex.", 'I paid seven dollars for a man whose only skill is being bald.'];

fs.mkdirSync(out, { recursive: true });

function wav(pcm: Buffer): Buffer {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(LIVE_SAMPLE_RATE, 24);
  head.writeUInt32LE(LIVE_SAMPLE_RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

async function one(way: string): Promise<void> {
  const ws = new WebSocket(`${URL}?key=${encodeURIComponent(geminiKey()!)}`);
  const send = (message: Record<string, unknown>) => ws.send(JSON.stringify(message));
  let chunks: Buffer[] = [];
  let said = '';
  let step = 0;
  await new Promise<void>((resolve) => {
    const ask = () => {
      if (step >= JOKES.length) return void ws.close();
      chunks = [];
      said = '';
      send({ realtimeInput: { text: JOKES[step]! } });
    };
    ws.on('open', () =>
      send({
        setup: {
          model: `models/${MODEL}`,
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { languageCode: 'en-US', voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
          systemInstruction: { parts: [{ text: BASE + WAYS[way] }] },
          outputAudioTranscription: {},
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
      fs.writeFileSync(path.join(out, `${way}-${step + 1}.wav`), wav(Buffer.concat(chunks)));
      console.log(`${way} ${step + 1}: "${said.trim()}"`);
      step += 1;
      setTimeout(ask, 500);
    });
    ws.on('close', () => resolve());
    ws.on('error', (err) => (console.log(`error ${err.message}`), resolve()));
  });
}

for (const way of Object.keys(WAYS)) await one(way);
process.exit(0);
