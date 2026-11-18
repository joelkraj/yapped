import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { repoRoot } from '../config.js';
import { env } from '../env.js';
import { localWhisper } from '../render/words.js';

/**
 * The producer's own ears: a transcriber on this computer that hears the creator while they are
 * still talking.
 *
 * The voice service only says what the creator said once they have finished, which is the moment the
 * cohost starts to answer, so anything the producer wants the cohost to know about their words
 * arrives one reply late. This listens to the same microphone audio as it comes in and reports the
 * sentence so far a couple of times a second. It needs faster-whisper on this computer; without it
 * there are no ears, and the producer goes by the voice service's own late account as before.
 */

export interface Ears {
  /** Microphone audio, as it arrives: 16-bit mono at the live sample rate. */
  hear(pcm: Buffer): void;
  close(): void;
}

const SCRIPT = path.join(repoRoot, 'engine', 'scripts', 'whisper-live.py');

/**
 * Start listening. `onHeard` gets the sentence so far while the creator talks (`final` false) and the
 * whole of it when they stop. Returns null when this computer cannot do it.
 */
/** Where the time went for one reading (all in ms): its run, the sound it read, how long the voice had been quiet when it began, and the sound waiting unread behind it. */
export interface EarsTiming {
  ms: number;
  audio?: number;
  quiet?: number;
  behind?: number;
  pause?: boolean;
}

export async function openEars(onHeard: (text: string, final: boolean, ms: number, timing?: EarsTiming) => void, onTrace?: (what: string) => void): Promise<Ears | null> {
  if (env('YAPPED_EARS') === 'off' || !(await localWhisper())) return null;
  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(env('YAPPED_PYTHON') ?? 'python', [SCRIPT, String(LIVE_SAMPLE_RATE), env('YAPPED_EARS_MODEL') ?? 'auto'], { windowsHide: true });
  } catch {
    return null;
  }
  let open = true;
  let ready = false;
  let rest = '';
  child.stdout.on('data', (data: Buffer) => {
    rest += data.toString();
    const lines = rest.split(/\r?\n/);
    rest = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const said = JSON.parse(line) as { ready?: boolean; device?: string; model?: string; text?: string; final?: boolean; ms?: number; audio?: number; quiet?: number; behind?: number; pause?: boolean; warm?: number };
        if (said.ready) {
          ready = true;
          onTrace?.(`ears ready (${said.model} on ${said.device})`);
        } else if (typeof said.text === 'string' && said.text.trim()) onHeard(said.text.trim(), said.final === true, said.ms ?? 0, { ms: said.ms ?? 0, audio: said.audio, quiet: said.quiet, behind: said.behind, ...(said.pause ? { pause: true } : {}) });
      } catch {
        // Not a line of ours.
      }
    }
  });
  child.stderr.on('data', () => undefined);
  child.on('error', () => (open = false));
  child.on('exit', () => {
    if (open) onTrace?.('ears stopped');
    open = false;
  });
  // A broken pipe when the transcriber has gone must not take the session down with it.
  child.stdin.on('error', () => (open = false));
  return {
    hear(pcm) {
      // Nothing is kept for it while the model is still loading: by then it would be old news.
      if (open && ready) child.stdin.write(pcm);
    },
    close() {
      if (!open) return;
      open = false;
      child.stdin.end();
      setTimeout(() => child.kill(), 1500).unref();
    },
  };
}
