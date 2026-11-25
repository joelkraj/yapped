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
/** How many of the reader's lines are made at once. fal allows 20 for the whole account, which the cohost's own voice calls share. */
const READER_AT_ONCE = 6;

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

  /**
   * A line, tried again when the voice service turns it away for being busy. fal allows 20 requests
   * at once for the whole account, and a game's lines used to go all at once: with 83 lines to make for
   * a mystery draft (the hand-outs by name, the read-back), it refused most of them with 429 and they
   * were shown on screen instead of spoken (test games of 2026-11-25).
   */
  async function loadTrying(text: string): Promise<void> {
    for (let tries = 0; ; tries += 1) {
      try {
        return await load(text);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (tries >= 3 || !/\b(?:429|5\d\d)\b|concurrent|fetch failed|timed? ?out|ECONNRESET/i.test(message)) throw err;
        await new Promise((resolve) => setTimeout(resolve, 800 * 2 ** tries));
      }
    }
  }

  return {
    voice,
    /**
     * Record every line, in the order given (a game lists what it reads first first), a few at a time,
     * giving up waiting after `timeoutMs`. Lines that are not ready in time go on being made: one that
     * is ready by the time it is read is spoken, and one that is not is shown instead.
     */
    async prepare(lines: string[], timeoutMs: number): Promise<{ ready: number; of: number; failed: string | null }> {
      let failed: string | null = null;
      const queue = [...new Set(lines)];
      const worker = async () => {
        for (let line = queue.shift(); line !== undefined; line = queue.shift()) await loadTrying(line).catch((err) => void (failed ??= err instanceof Error ? err.message : String(err)));
      };
      const all = Promise.all(Array.from({ length: Math.min(READER_AT_ONCE, queue.length) }, worker));
      await Promise.race([all, new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
      return { ready: lines.filter((line) => ready.has(line)).length, of: lines.length, failed };
    },
    /** The recording of a line as 16-bit PCM, or null if there is none. */
    get: (text: string): Buffer | null => ready.get(text) ?? null,
  };
}
