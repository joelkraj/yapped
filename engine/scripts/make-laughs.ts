/**
 * Records a cohost's laughs, in its own live voice, and keeps the ones that sound like a person
 * (`personas/<id>-sounds/laughs/`).
 *
 *   npx tsx scripts/make-laughs.ts [persona] [voice]
 *
 * Asked to laugh in the middle of a game, the live voice either does not, or says "ha ha ha" as words.
 * Asked for nothing but a laugh, it can do a real one about half the time. So each kind is asked for
 * several times here, a listening model marks every take, and only the real ones are kept. The engine
 * plays one at the head of the cohost's reply when the creator says something funny (cohost/laughs.ts).
 * Makes a few cents of real calls.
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
const JUDGE = 'gemini-3.8-flash';
const URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const TAKES = 4; // one for each thing the friend says
const KEEP_FROM = 9; // how real a take has to sound, of 10
/** A laugh in front of a line is short, and a long take cut short sounds cut: only takes that are short by themselves. */
const LONGEST_MS = 1600;
/** Added to the names, so a second run adds to the first: `make-laughs.ts gremlin Fenrir b`. */
const run = process.argv[4] ?? 'a';

/** The laughs, by name, and how each is asked for. */
const LAUGHS: [string, string][] = [
  ['chuckle', 'a low, warm chuckle'],
  ['burst', 'a sudden burst of laughter you could not hold in'],
  ['short', 'a short real laugh, under a second, that got out before you could stop it'],
  ['caught', 'one quick surprised laugh, caught off guard'],
  ['mean', 'a short, delighted laugh at their expense'],
  ['nose', 'a quick laugh through the nose that turns into a real one'],
];
/** What the friend says, so the laugh is a reaction and not a performance. */
const JOKES = ['Johnny would absolutely lose a fight to a pigeon with a grudge.', 'I paid seven dollars for a man whose only skill is being bald.', 'That fog machine has seen more drama than my ex.', 'He is going to get robbed by his own getaway car.'];

const out = path.join(repoRoot, 'personas', `${persona}-sounds`, 'laughs');
fs.mkdirSync(out, { recursive: true });
const BYTES_PER_MS = (LIVE_SAMPLE_RATE * 2) / 1000;

function trim(pcm: Buffer): Buffer {
  const loud = (i: number) => Math.abs(pcm.readInt16LE(i)) > 500;
  let from = 0;
  let to = pcm.length - 2;
  while (from < to && !loud(from)) from += 2;
  while (to > from && !loud(to)) to -= 2;
  const pad = Math.round(30 * BYTES_PER_MS);
  return pcm.subarray(Math.max(0, from - pad), Math.min(pcm.length, to + pad));
}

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

/** How real a take sounds, and whether there are words in it, by a model that listens. */
async function judge(pcm: Buffer): Promise<{ real: number; words: boolean; kind: string } | null> {
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${JUDGE}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': geminiKey()! },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { inlineData: { mimeType: 'audio/wav', data: wav(pcm).toString('base64') } },
              { text: 'A short clip that is meant to be one person laughing and nothing else. Judge only the sound. JSON only: {"how_real_0_to_10": n, "has_spoken_words": bool, "kind": "real laugh | chuckle | spoken syllables ha ha | not a laugh"}. A real laugh has breath in it, uneven rhythm and pitch that breaks; "ha ha ha" pronounced as syllables is not one and scores under 5.' },
            ],
          },
        ],
        generationConfig: { responseMimeType: 'application/json', temperature: 0 },
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
    const verdict = JSON.parse((json.candidates?.[0]?.content?.parts ?? []).filter((part) => !part.thought).map((part) => part.text ?? '').join('')) as Record<string, unknown>;
    return { real: Number(verdict.how_real_0_to_10) || 0, words: verdict.has_spoken_words === true, kind: String(verdict.kind ?? '') };
  } catch {
    return null;
  }
}

const ws = new WebSocket(`${URL}?key=${encodeURIComponent(geminiKey()!)}`);
const send = (message: Record<string, unknown>) => ws.send(JSON.stringify(message));
let chunks: Buffer[] = [];
let said = '';
let step = 0;
let take = 0;
const kept: Record<string, { ms: number; real: number; kind: string }> = fs.existsSync(path.join(out, 'laughs.json')) ? ((JSON.parse(fs.readFileSync(path.join(out, 'laughs.json'), 'utf8')) as { laughs?: Record<string, { ms: number; real: number; kind: string }> }).laughs ?? {}) : {};
/** Every take, judged once they are all in: judging between takes left the voice service idle, and it hung up. */
const takes: { file: string; pcm: Buffer; said: string }[] = [];
async function finish() {
  for (const one of takes) {
    const ms = Math.round(one.pcm.length / BYTES_PER_MS);
    const verdict = ms >= 350 && ms <= LONGEST_MS ? await judge(one.pcm) : null;
    const good = !!verdict && verdict.real >= KEEP_FROM && !verdict.words;
    console.log(`${one.file}: ${ms} ms, written down as "${one.said.slice(0, 50)}", ${verdict ? `${verdict.kind}, real ${verdict.real}${verdict.words ? ', has words' : ''}` : 'not judged'}${good ? '  KEPT' : ''}`);
    if (!good) continue;
    fs.writeFileSync(path.join(out, `${one.file}.pcm`), one.pcm);
    kept[one.file] = { ms, real: verdict.real, kind: verdict.kind };
  }
  fs.writeFileSync(path.join(out, 'laughs.json'), JSON.stringify({ voice, rate: LIVE_SAMPLE_RATE, laughs: kept }, null, 2));
  console.log(`kept ${Object.keys(kept).length} of ${takes.length} takes in ${out}`);
  process.exit(0);
}

const ask = () => {
  if (step >= LAUGHS.length) {
    ws.close();
    return void finish();
  }
  chunks = [];
  said = '';
  send({ realtimeInput: { text: `PRODUCER: This time your laugh is ${LAUGHS[step]![1]}. Only the laugh, no words.

Your friend says: "${JOKES[take % JOKES.length]}"` } });
};

ws.on('open', () =>
  send({
    setup: {
      model: `models/${MODEL}`,
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { languageCode: 'en-US', voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
      systemInstruction: { parts: [{ text: 'You are on a call with your best friend, who is very funny, in the middle of a game. Whatever your friend says, you laugh, and that is your whole reply: actual laughter, the sound a person makes when something is funny, with breath in it, uneven, unplanned. Not a cough, not a gasp, not a sigh: laughing. It is never a word: you never pronounce the syllables "ha", "haha" or "hehe". Nothing before the laugh and nothing after it. Messages starting "PRODUCER:" are from the producer: never read them aloud.' }] },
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
  const [name] = LAUGHS[step]!;
  takes.push({ file: `${name}-${run}${take + 1}`, pcm: trim(Buffer.concat(chunks)), said: said.trim() });
  if (++take >= TAKES) {
    step += 1;
    take = 0;
  }
  setTimeout(ask, 300);
});
ws.on('close', (code, reason) => {
  if (step < LAUGHS.length) (console.log(`closed early ${code} ${reason.toString().slice(0, 200)}`), void finish());
});
ws.on('error', (err) => console.log(`error ${err.message}`));
