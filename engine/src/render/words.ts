import { learnInterests } from '../creator/interests.js';
import { linesFromWords, rememberRecording } from '../cohost/memory.js';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Timeline, TrackRef } from '@yapped/shared';
import { repoRoot } from '../config.js';
import { env } from '../env.js';
import { ffmpeg, run } from '../ffmpeg.js';
import { studioFree } from '../live/open.js';
import { loudness } from './avatar.js';
import { paid } from '../budget/budget.js';
import { tidyWords } from './word-text.js';

/** One spoken word, on the session clock. */
export interface Word {
  text: string;
  startSec: number;
  endSec: number;
  /** `producer` is assigned in post from the timed reader events on the cohost voice track. */
  speaker: 'creator' | 'cohost' | 'producer';
}

const MODEL = 'fal-ai/elevenlabs/speech-to-text';
/** Long recordings go up in pieces: the audio travels inside the request. */
const PIECE_SEC = 300;

interface FalWord {
  text: string;
  start?: number;
  end?: number;
  type: string;
}

async function transcribePiece(file: string, key: string, tagSounds = false): Promise<FalWord[]> {
  const audio = await fsp.readFile(file);
  paid('transcription', audio.length / 6000, 'paid transcription'); // 48 kb/s pieces: bytes / 6000 is seconds. Waits once the budget is spent (budget/budget.ts).
  const res = await fetch(`https://fal.run/${MODEL}`, {
    method: 'POST',
    headers: { authorization: `Key ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ audio_url: `data:audio/mpeg;base64,${audio.toString('base64')}`, language_code: 'eng', diarize: false, tag_audio_events: tagSounds }),
    signal: AbortSignal.timeout(240_000),
  });
  if (!res.ok) throw new Error(`fal rejected the transcription (${res.status}). ${(await res.text().catch(() => '')).slice(0, 300)}`);
  const json = (await res.json()) as { words?: FalWord[] };
  return json.words ?? [];
}

const WHISPER = path.join(repoRoot, 'engine', 'scripts', 'whisper-words.py');
const python = () => env('YAPPED_PYTHON') ?? 'python';

let whisperReady: Promise<boolean> | null = null;
/** Whether this computer can transcribe by itself: Python with faster-whisper installed. Asked once. */
export function localWhisper(): Promise<boolean> {
  return (whisperReady ??= run(python(), [WHISPER, '--check']).then(
    ({ stdout }) => (JSON.parse(stdout.toString().trim().split(/\r?\n/).at(-1) ?? '{}') as { ok?: boolean }).ok === true,
    () => false,
  ));
}

/**
 * Which transcriber to use. YAPPED_STT says: "local" (this computer, with faster-whisper) or "fal" (the
 * paid service). Unset, this computer is used when it can do it, and the paid service when it cannot.
 */
export async function transcriber(): Promise<'local' | 'fal'> {
  const wanted = env('YAPPED_STT');
  if (wanted === 'fal') return 'fal';
  if (wanted === 'local') return 'local';
  return (await localWhisper()) ? 'local' : 'fal';
}

/**
 * Whisper stretches a word that follows a silence back into the silence: "All" at the start of a line
 * can be given half a second. Captions and cuts go by where a word starts, so a word is never allowed
 * to be longer than it could take to say, and the slack is taken off its start.
 */
export function trimStart(text: string, start: number, end: number): number {
  const longest = Math.max(0.3, 0.15 + 0.07 * text.replace(/[^\p{L}\p{N}]/gu, '').length);
  return Math.max(start, end - longest);
}

const SNAP_WINDOW = 0.01;

/**
 * Move each word's start to where its sound begins.
 *
 * Whisper's word times come from where the model was paying attention, not from the sound, so a word
 * after a pause is often said to start in the silence before it: on a real session, a quarter of the
 * words did. The sound itself settles it. `levels` is the track's loudness every 10 ms; a word starts
 * at the first moment inside it that is clearly louder than the track's quiet.
 */
export function snapToSound(words: { start: number; end: number }[], levels: number[]): number[] {
  const sorted = [...levels].sort((a, b) => a - b);
  const quiet = sorted[Math.floor(sorted.length * 0.2)] ?? 0;
  const loud = sorted[Math.floor(sorted.length * 0.9)] ?? 0;
  // Above the room's quiet by a clear margin, but far below ordinary speech.
  const heard = Math.max(0.004, quiet * 2, quiet + (loud - quiet) * 0.12);
  return words.map((word) => {
    const from = Math.max(0, Math.round(word.start / SNAP_WINDOW));
    // Never past the last tenth of a second of the word: a start has to leave it some length.
    const to = Math.min(levels.length, Math.round((word.end - 0.1) / SNAP_WINDOW));
    for (let i = from; i < to; i++) if (levels[i]! >= heard) return Math.max(word.start, i * SNAP_WINDOW);
    return word.start;
  });
}

/** One track, transcribed on this computer. The whole file at once: nothing has to travel. */
async function localTrackWords(projectDir: string, track: TrackRef, speaker: Exclude<Word['speaker'], 'producer'>): Promise<Word[]> {
  const { stdout } = await run(python(), [WHISPER, path.join(projectDir, track.file), env('YAPPED_WHISPER_MODEL') ?? 'auto']);
  const result = JSON.parse(stdout.toString().trim().split(/\r?\n/).at(-1) ?? '{}') as { words?: { text: string; start: number; end: number }[] };
  if (!result.words) throw new Error('the local transcriber gave no words');
  const levels = await loudness(path.join(projectDir, track.file), SNAP_WINDOW).catch(() => [] as number[]);
  const starts = levels.length ? snapToSound(result.words, levels) : result.words.map((word) => word.start);
  return result.words.map((word, i) => ({ text: word.text, startSec: track.offsetSec + trimStart(word.text, starts[i]!, word.end), endSec: track.offsetSec + word.end, speaker }));
}

/**
 * A non-speech sound the transcriber heard on one track: "(laughs)", "(sighs)", "(groans)". Kept apart
 * from the words, so captions never show them, for the moment picker to read.
 */
export interface Sound {
  text: string;
  startSec: number;
  endSec: number;
  speaker: Word['speaker'];
}

async function trackWords(projectDir: string, track: TrackRef, speaker: Exclude<Word['speaker'], 'producer'>, key: string, sounds?: Sound[]): Promise<Word[]> {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'yapped-words-'));
  const out: Word[] = [];
  try {
    for (let from = 0; from < track.durationSec; from += PIECE_SEC) {
      const piece = path.join(tmp, `${from}.mp3`);
      await ffmpeg(['-ss', String(from), '-t', String(PIECE_SEC), '-i', path.join(projectDir, track.file), '-ac', '1', '-ar', '16000', '-b:a', '48k', piece]);
      for (const word of await transcribePiece(piece, key, !!sounds)) {
        if (word.start === undefined || word.end === undefined) continue;
        if (word.type === 'audio_event') sounds?.push({ text: word.text.replace(/[()[\]]/g, '').trim().toLowerCase(), startSec: track.offsetSec + from + word.start, endSec: track.offsetSec + from + word.end, speaker });
        if (word.type !== 'word') continue;
        out.push({ text: word.text, startSec: track.offsetSec + from + word.start, endSec: track.offsetSec + from + word.end, speaker });
      }
    }
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
  return out;
}

/**
 * Every word both of them said, with when it was said, on the session clock.
 *
 * The live transcript only knows roughly when a line ended. Captions that land on the word need the
 * word's own time, so each voice track is transcribed again here, once, and the result is kept in the
 * project (`events/words.json`).
 *
 * It is done on this computer when it has faster-whisper, and nothing leaves it. Otherwise, or if that
 * fails, the audio is sent to a paid speech-to-text service. The local one does not hear laughs as
 * sounds, only as words ("ha ha"), which the moment picker reads as laughs anyway.
 *
 * The words come back as captions show them (`tidyWords`): separators from the cohost's reply text taken
 * out, and a bid the record shows being made put right. The kept transcript is left as it was heard.
 */
export async function sessionWords(projectDir: string, timeline: Timeline): Promise<Word[]> {
  const words = await transcribedWords(projectDir, timeline);
  const record = await fsp.readFile(path.join(projectDir, timeline.events ?? 'events/session.jsonl'), 'utf8').catch(() => '');
  const events: { t: number; type: string }[] = [];
  for (const line of record.split('\n')) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // A line cut off by a crash: the rest of the record still counts.
    }
  }
  return tidyWords(words, events);
}

async function transcribedWords(projectDir: string, timeline: Timeline): Promise<Word[]> {
  const cache = path.join(projectDir, 'events', 'words.json');
  try {
    return JSON.parse(await fsp.readFile(cache, 'utf8')) as Word[];
  } catch {
    // Not transcribed yet.
  }
  const key = env('FAL_KEY');
  const mic = timeline.tracks.find((track) => track.id === 'creator-mic');
  const voice = timeline.tracks.find((track) => track.id === 'cohost-voice');
  const sounds: Sound[] = [];
  let words: Word[] | null = null;
  let by = 'fal';
  if ((await transcriber()) === 'local') {
    // This is the step that uses the graphics card. A cut that began before the next game was opened
    // reached it a minute into that game, so it checks again here.
    await studioFree();
    try {
      words = [...(mic ? await localTrackWords(projectDir, mic, 'creator') : []), ...(voice ? await localTrackWords(projectDir, voice, 'cohost') : [])];
      by = 'local';
    } catch (err) {
      // Carry on with the paid service if there is one, so a session is never left uncut.
      console.log(`[words] the local transcriber failed, ${key ? 'using the paid service' : 'and there is no paid service to fall back to'}: ${err instanceof Error ? err.message.slice(0, 200) : err}`);
      if (!key) throw err;
    }
  }
  if (!words) {
    if (!key) throw new Error('Word timings need faster-whisper on this computer, or a FAL_KEY in the .env file.');
    // The creator's laughs and groans are heard in the same pass, so they cost nothing extra.
    words = [...(mic ? await trackWords(projectDir, mic, 'creator', key, sounds) : []), ...(voice ? await trackWords(projectDir, voice, 'cohost', key) : [])];
  }
  words.sort((a, b) => a.startSec - b.startSec);
  await fsp.writeFile(cache, JSON.stringify(words));
  await fsp.writeFile(path.join(projectDir, 'events', 'words-by.json'), JSON.stringify({ by, at: new Date().toISOString() }));
  await fsp.writeFile(path.join(projectDir, 'events', 'sounds.json'), JSON.stringify(sounds));
  // The recording has its own account of what was said now, and it is a better one than was heard
  // live: the cohost's memories of this session are written again from it. Nothing waits on that.
  void rememberFromTranscript(projectDir, words).catch((err: unknown) => console.log(`[memory] could not rewrite this session's memories from its recording: ${err instanceof Error ? err.message.slice(0, 160) : err}`));
  return words;
}

/**
 * Write a session's memories again from the recording's transcript, once. The session left a note of
 * whose they are (`events/memory.json`); a session with no such note (a test, a session with memory
 * off, one recorded before this) is left alone.
 */
export async function rememberFromTranscript(projectDir: string, words: Word[]): Promise<boolean> {
  const file = path.join(projectDir, 'events', 'memory.json');
  let note: { persona?: string; names?: { creator: string; cohost: string }; sessionId?: string; game?: string; deck?: string; done?: boolean };
  try {
    note = JSON.parse(await fsp.readFile(file, 'utf8')) as typeof note;
  } catch {
    return false;
  }
  if (note.done || !note.persona || !note.names || !note.sessionId) return false;
  // The reader names each item on the cohost's own track: that is nobody's talk.
  const read: { startSec: number; endSec: number }[] = [];
  try {
    for (const line of (await fsp.readFile(path.join(projectDir, 'events', 'session.jsonl'), 'utf8')).split(/\r?\n/)) {
      if (!line.includes('"reader"')) continue;
      const event = JSON.parse(line) as { type?: string; t?: number; ms?: number };
      if (event.type === 'reader' && typeof event.t === 'number') read.push({ startSec: event.t, endSec: event.t + (event.ms ?? 1500) / 1000 + 0.3 });
    }
  } catch {
    // No log of the reader: its lines stay in, as the cohost's.
  }
  const result = await rememberRecording(note.persona, words, note.names, note.sessionId, { ...(note.game ? { game: note.game } : {}), ...(note.deck ? { deck: note.deck } : {}) }, read);
  // What Joel is into, read again from the recording's truer words (a session counts once per interest).
  void learnInterests(linesFromWords(words, note.names, read), note.names.creator, note.sessionId).catch(() => undefined);
  if (!result) return false;
  await fsp.writeFile(file, JSON.stringify({ ...note, done: true, at: new Date().toISOString(), removed: result.removed.map((row) => row.text), written: result.written.map((row) => row.text) }, null, 2));
  console.log(`[memory] rewrote this session's memories from its recording: ${result.removed.length} taken out, ${result.written.length} written`);
  return true;
}

/**
 * The creator's non-speech sounds: laughs above all. A session transcribed before these were kept gets
 * one more pass over the creator's mic, once, and the result is kept in `events/sounds.json`.
 */
export async function sessionSounds(projectDir: string, timeline: Timeline): Promise<Sound[]> {
  const cache = path.join(projectDir, 'events', 'sounds.json');
  try {
    return JSON.parse(await fsp.readFile(cache, 'utf8')) as Sound[];
  } catch {
    // Not listened for yet.
  }
  const key = env('FAL_KEY');
  const mic = timeline.tracks.find((track) => track.id === 'creator-mic');
  if (!key || !mic) return [];
  const sounds: Sound[] = [];
  await trackWords(projectDir, mic, 'creator', key, sounds);
  await fsp.writeFile(cache, JSON.stringify(sounds));
  return sounds;
}
