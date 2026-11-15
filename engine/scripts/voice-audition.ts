// Does the voice actually carry emotion? Gives the same four moods to several
// voices, saves each reply as a WAV to listen to, and measures whether the
// loudness and the pace really change between moods. If a voice sounds the
// same angry as bored, no amount of direction will show in it.
//
// Needs FAL_KEY. Makes real, billed calls (a few cents).
//   pnpm --filter @yapped/engine voice-audition                (a default set of voices)
//   pnpm --filter @yapped/engine voice-audition rex leo eve    (the ones you name)
import fs from 'node:fs';
import path from 'node:path';
import type { LiveEvent } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { getPersona } from '../src/cohost/persona.js';
import { repoRoot } from '../src/config.js';
import { openGeminiCohost } from '../src/live/gemini-live.js';
import { openLiveCohost, type LiveCohostHandlers, type LiveCohostOptions } from '../src/live/grok-voice.js';
import type { Persona } from '@yapped/shared';

// The audition picks the voice itself, so it opens each service directly rather than through the model switch.
const openDirect = (p: Persona, setup: string, h: LiveCohostHandlers, o: LiveCohostOptions) => openLiveCohost(p, setup, h, { ...o, provider: process.argv.some((x) => x === '--model=openai') ? 'openai' : 'grok' });

// --model=grok|openai|gemini picks the service; the remaining words are that service's voice names.
const model = process.argv.find((a) => a.startsWith('--model='))?.slice(8) ?? 'grok';
const named = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const DEFAULT_VOICES: Record<string, string[]> = { grok: ['rex', 'leo', 'sal', 'ara', 'eve', 'orion', 'helix'], openai: ['cedar', 'marin', 'ash', 'verse', 'ballad'], gemini: ['Fenrir', 'Puck', 'Charon', 'Algenib', 'Orus'] };
const voices = named.length ? named : (DEFAULT_VOICES[model] ?? []);
const MOODS: [string, string][] = [
  ['bored', 'An item you do not care about just came up. Bored, flat, barely bothering. A few words.'],
  ['rage', 'They just took the item you wanted most, after a long fight. You just snapped. Loud, fast, swearing, straight at them. Two short bursts.'],
  ['gloat', 'You just won the fight for the best item on the board. You are unbearable. Laugh in their face, out loud, and rub it in.'],
  ['sulk', 'You are furious and you are losing, so it stays behind your teeth. Quiet. Slow. Two or three words at a time.'],
];
const outDir = path.join(repoRoot, 'lab', 'auditions');
fs.mkdirSync(outDir, { recursive: true });
const persona = await getPersona('gremlin');
const setup = 'You are in the middle of an auction game against the creator. Messages starting "PRODUCER:" are private stage directions: act on them, never read them aloud.';

function wav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(LIVE_SAMPLE_RATE, 24);
  header.writeUInt32LE(LIVE_SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** Loudness of the voiced parts only (root mean square over frames that are not silence), on a 0 to 100 scale. */
function loudness(pcm: Buffer): number {
  const frame = (LIVE_SAMPLE_RATE / 50) * 2;
  const levels: number[] = [];
  for (let at = 0; at + frame <= pcm.length; at += frame) {
    let sum = 0;
    for (let i = at; i < at + frame; i += 2) sum += pcm.readInt16LE(i) ** 2;
    const rms = Math.sqrt(sum / (frame / 2));
    if (rms > 300) levels.push(rms);
  }
  return levels.length ? (levels.reduce((a, b) => a + b, 0) / levels.length / 32768) * 100 : 0;
}

interface Take {
  text: string;
  loud: number;
  wordsPerSec: number;
}

async function audition(voice: string): Promise<Record<string, Take> | null> {
  const takes: Record<string, Take> = {};
  let chunks: Buffer[] = [];
  let text = '';
  let waiting: ((ok: boolean) => void) | null = null;
  const until = (ms: number) => new Promise<boolean>((resolve) => {
    waiting = resolve;
    setTimeout(() => resolve(false), ms);
  });
  let failed = '';
  const cohost = (model === 'gemini' ? openGeminiCohost : openDirect)(
    persona,
    setup,
    {
      onEvent: (event: LiveEvent) => {
        if (event.type === 'cohost-text') text += event.delta;
        else if (event.type === 'error') failed = event.message;
        if (event.type === 'ready' || event.type === 'cohost-done' || event.type === 'error') waiting?.(event.type !== 'error');
      },
      onAudio: (pcm) => chunks.push(pcm),
    },
    { voice, instantPlayback: true },
  );
  try {
    if (!(await until(15_000))) return null;
    for (const [mood, direction] of MOODS) {
      chunks = [];
      text = '';
      cohost.note(direction, true);
      if (!(await until(20_000)) || chunks.length === 0) continue;
      const pcm = Buffer.concat(chunks);
      const seconds = pcm.length / (LIVE_SAMPLE_RATE * 2);
      fs.writeFileSync(path.join(outDir, `${model}-${voice}-${mood}.wav`), wav(pcm));
      takes[mood] = { text: text.trim(), loud: loudness(pcm), wordsPerSec: text.trim().split(/\s+/).length / seconds };
    }
    return takes;
  } finally {
    cohost.close();
    if (failed) console.log(`  ${voice}: ${failed}`);
  }
}

console.log(`Auditioning ${model}: ${voices.join(', ')} as ${persona.name}…\n`);
const moods = MOODS.map(([mood]) => mood);
console.log(`${'voice'.padEnd(8)}${moods.map((m) => `${m} loud/pace`.padStart(18)).join('')}   loudest÷quietest   fastest÷slowest`);
for (const voice of voices) {
  const takes = await audition(voice);
  if (!takes || Object.keys(takes).length < 2) {
    console.log(`${voice.padEnd(8)}  no usable replies`);
    continue;
  }
  const got = Object.values(takes);
  const ratio = (pick: (t: Take) => number) => (Math.max(...got.map(pick)) / Math.max(0.01, Math.min(...got.map(pick)))).toFixed(2);
  const cells = moods.map((m) => (takes[m] ? `${takes[m]!.loud.toFixed(1)} / ${takes[m]!.wordsPerSec.toFixed(1)}` : 'none').padStart(18)).join('');
  console.log(`${voice.padEnd(8)}${cells}${ratio((t) => t.loud).padStart(20)}${ratio((t) => t.wordsPerSec).padStart(18)}`);
  for (const m of moods) if (takes[m]) console.log(`           ${m.padEnd(6)} "${takes[m]!.text.slice(0, 90)}"`);
}
console.log(`\nLoud is the level of the voiced parts (0 to 100); pace is words per second.`);
console.log(`A voice that carries emotion shows clear ratios (well above 1.0). Listen to the files in:\n${outDir}`);
process.exit(0);
