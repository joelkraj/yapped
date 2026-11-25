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
 *
 * Two models listen when the graphics card has room: a small one for every reading that has to be
 * quick (the sentence so far, and a short line at its pause) and the main one for a longer line at
 * its pause, and for any line whose reading at the pause was unsure. YAPPED_EARS_FAST names the small
 * one: small.en unless set, 'off' for the main model alone, as it was before 2026-11-25. See
 * engine/scripts/whisper-live.py for the measurements, and engine/scripts/ears-replay.py to make them
 * again on a recorded microphone track.
 */

export interface Ears {
  /** Microphone audio, as it arrives: 16-bit mono at the live sample rate. */
  hear(pcm: Buffer): void;
  close(): void;
}

const SCRIPT = path.join(repoRoot, 'engine', 'scripts', 'whisper-live.py');

/**
 * Where the time went for one reading (all in ms): its run, the sound it read, how long the voice had
 * been quiet when it began, and the sound waiting unread behind it. `quiet` plus `behind` is how long
 * after the creator's last sound the reading arrived. `by` is the model that made it, and `logprob`
 * how sure that model said it was (the average log-probability of its words: 0 is certain, and a
 * pause's reading under -0.6 is not taken as final: the line is read again when it is over). `reused`
 * marks a final reading that is the pause's reading over again, with no second run (so `ms` is 0).
 */
export interface EarsTiming {
  ms: number;
  audio?: number;
  quiet?: number;
  behind?: number;
  pause?: boolean;
  by?: string;
  logprob?: number;
  reused?: boolean;
}

/** What a session can tell its ears before they open. */
export interface EarsOptions {
  /**
   * A hint for the transcriber, as the running text Whisper takes ahead of the sound: it leans towards
   * the names and the turns of phrase in it. Only the reading of a short line (1.6 s or less) is given
   * it. Build it with `whoAmIHotwords`; the auction passes none, because a hint made of bids made the
   * small model read his "Yup." as "Nope." (59 of his lines, 2026-11-25).
   */
  hotwords?: string;
}

// The decks hold 14 to 20 names and the hint was measured with 20. Past twice that it would be cut off
// by the transcriber anyway, in the middle of a name.
const MOST_NAMES = 40;

/**
 * What the ears are told to expect in Who Am I: the names on the deck's cards, inside the question a
 * guess is asked as. Without it medium wrote his "Am I" as "and my" or "My" in five sessions ("and my
 * door." was Thor), and the small model did on 9 of 75 short lines.
 *
 * The shape is the measured one (five Who Am I sessions, 75 short lines, 2026-11-25). One question
 * holding every name mended 12 of those lines and harmed none: all nine "and my" became "Am I", "At my
 * door." became "Am I Thor?", and no yes or no changed. The names as a bare list mended none of the
 * "and my" on the small model and once sent it into "Hulk, Hulk, Hulk" for a whole line; a question
 * for each name ("Am I Thor? Am I Hulk?") made it write "Am I Batman?" over a mumble. The names sit
 * in the middle and the hint ends on two words that are no guess, because a model with nothing to go
 * on says the end of its hint back.
 */
export function whoAmIHotwords(names: string[]): string {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const name of names) {
    // Inside the one question, a comma or a question mark in a name would read as the end of that name.
    const clean = name.replace(/[\s,?]+/g, ' ').trim();
    if (!clean || seen.has(clean.toLowerCase())) continue;
    seen.add(clean.toLowerCase());
    kept.push(clean);
  }
  const some = kept.slice(0, MOST_NAMES);
  if (!some.length) return '';
  const listed = some.length === 1 ? some[0]! : `${some.slice(0, -1).join(', ')} or ${some.at(-1)!}`;
  return `Am I ${listed}? Do I?`;
}

/**
 * The transcriber's command line after the script's own path: the sample rate, the main model, the
 * small model for quick readings, and what to expect. `setting` reads the environment.
 */
export function earsArguments(setting: (name: string) => string | undefined, options: EarsOptions = {}): string[] {
  const hotwords = (options.hotwords ?? '').replace(/\s+/g, ' ').trim();
  return [
    String(LIVE_SAMPLE_RATE),
    setting('YAPPED_EARS_MODEL') ?? 'auto',
    `--fast=${setting('YAPPED_EARS_FAST') ?? 'small.en'}`,
    ...(hotwords ? [`--hotwords=${hotwords}`] : []),
  ];
}

/** One line the transcriber printed, as what to do with it; null for a line that is not one of its own. */
export type EarsLine =
  | { kind: 'ready'; trace: string }
  | { kind: 'trace'; trace: string }
  | { kind: 'heard'; text: string; final: boolean; timing: EarsTiming };

export function readEarsLine(line: string): EarsLine | null {
  let said: { ready?: boolean; device?: string; model?: string; fast?: string; no_fast?: string; text?: string; final?: boolean; ms?: number; audio?: number; quiet?: number; behind?: number; pause?: boolean; by?: string; logprob?: number; reused?: boolean; warm?: number };
  try {
    said = JSON.parse(line) as typeof said;
  } catch {
    return null;
  }
  if (!said || typeof said !== 'object') return null;
  if (said.ready) {
    // Which models are listening is in the session log, so a slow or misread line can be traced to one.
    const quick = said.fast ? `, quick readings by ${said.fast}` : said.no_fast && said.no_fast !== 'switched off' ? `, no quick model: ${said.no_fast}` : '';
    return { kind: 'ready', trace: `ears ready (${said.model} on ${said.device}${quick})` };
  }
  if (typeof said.text === 'string' && said.text.trim()) {
    return {
      kind: 'heard',
      text: said.text.trim(),
      final: said.final === true,
      timing: {
        ms: said.ms ?? 0,
        audio: said.audio,
        quiet: said.quiet,
        behind: said.behind,
        ...(said.pause ? { pause: true } : {}),
        ...(said.by ? { by: said.by } : {}),
        ...(typeof said.logprob === 'number' ? { logprob: said.logprob } : {}),
        ...(said.reused ? { reused: true } : {}),
      },
    };
  }
  // The small model failed in the middle of a session: the main one reads everything from here.
  if (typeof said.no_fast === 'string') return { kind: 'trace', trace: `ears: the quick model stopped (${said.no_fast}), every reading is the main model's now` };
  return null;
}

/**
 * Start listening. `onHeard` gets the sentence so far while the creator talks (`final` false) and the
 * whole of it when they stop. `options` is what the session knows before it starts (the names in a
 * Who Am I deck). Returns null when this computer cannot do it.
 */
export async function openEars(onHeard: (text: string, final: boolean, ms: number, timing?: EarsTiming) => void, onTrace?: (what: string) => void, options: EarsOptions = {}): Promise<Ears | null> {
  if (env('YAPPED_EARS') === 'off' || !(await localWhisper())) return null;
  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(env('YAPPED_PYTHON') ?? 'python', [SCRIPT, ...earsArguments(env, options)], { windowsHide: true });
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
      const said = readEarsLine(line);
      if (!said) continue; // not a line of ours
      if (said.kind === 'ready') ready = true;
      try {
        if (said.kind === 'heard') onHeard(said.text, said.final, said.timing.ms, said.timing);
        else onTrace?.(said.trace);
      } catch (error) {
        // What the session does with a line must not stop the next one being read. It never did (the
        // failure used to be swallowed along with the lines that were not the transcriber's), but now it is said.
        try {
          onTrace?.(`ears: a line was heard and not handled (${error instanceof Error ? error.message : String(error)})`);
        } catch {
          // Nothing more to be done about it here.
        }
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
