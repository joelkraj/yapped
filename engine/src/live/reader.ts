import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Persona } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { projectsDir } from '../config.js';
import { env } from '../env.js';
import { ffmpeg } from '../ffmpeg.js';
import { speak, voiceReady } from '../voice/fal-tts.js';

/** The reader's voice (an ElevenLabs voice name). Flat and unlike the cohost's. Change it with YAPPED_READER_VOICE. */
const readerVoice = () => env('YAPPED_READER_VOICE') || 'Brian';

/**
 * The reader: the third voice on the set, who names each item and says
 * nothing else. Its lines are known before the game starts, so they are
 * recorded up front and played back instantly; speech made on the spot takes
 * several seconds, which an item reveal cannot wait for.
 *
 * Recordings are kept on this machine (projects/_reader), so a deck costs
 * one set of voice calls the first time it is played and nothing after that.
 */
export function createReader(persona: Persona) {
  const voice = readerVoice();
  const dir = path.join(projectsDir, '_reader', voice.replace(/[^\w-]/g, '_'));
  const ready = new Map<string, Buffer>();

  async function load(text: string): Promise<void> {
    if (ready.has(text)) return;
    const file = path.join(dir, `${createHash('sha1').update(text).digest('hex').slice(0, 16)}.pcm`);
    const kept = await fsp.readFile(file).catch(() => null);
    if (kept?.length) {
      ready.set(text, kept);
      return;
    }
    if (!voiceReady()) return;
    // The persona's voice settings with the reader's voice, slowed to an even, flat read.
    const { url } = await speak({ ...persona, voice: { ...persona.voice, voice, stability: 0.7, speed: 1 } }, text);
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`could not fetch the reader's line (${res.status})`);
    await fsp.mkdir(dir, { recursive: true });
    const source = `${file}.src`;
    await fsp.writeFile(source, Buffer.from(await res.arrayBuffer()));
    try {
      // Trim the silence either side, so the line starts the instant it is cued.
      await ffmpeg(['-v', 'error', '-i', source, '-af', 'silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse', '-f', 's16le', '-ac', '1', '-ar', String(LIVE_SAMPLE_RATE), file]);
    } finally {
      await fsp.rm(source, { force: true });
    }
    ready.set(text, await fsp.readFile(file));
  }

  return {
    voice,
    /** Record every line, giving up waiting after `timeoutMs`. Lines that are not ready in time are shown instead of spoken. */
    async prepare(lines: string[], timeoutMs: number): Promise<{ ready: number; of: number; failed: string | null }> {
      let failed: string | null = null;
      const all = Promise.all(lines.map((line) => load(line).catch((err) => void (failed ??= err instanceof Error ? err.message : String(err)))));
      await Promise.race([all, new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
      return { ready: lines.filter((line) => ready.has(line)).length, of: lines.length, failed };
    },
    /** The recording of a line as 16-bit PCM, or null if there is none. */
    get: (text: string): Buffer | null => ready.get(text) ?? null,
  };
}
