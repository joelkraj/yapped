import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Timeline, TrackRef } from '@yapped/shared';
import { env } from '../env.js';
import { ffmpeg } from '../ffmpeg.js';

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
 * project (`events/words.json`). The audio is sent to a speech-to-text service to do it.
 */
export async function sessionWords(projectDir: string, timeline: Timeline): Promise<Word[]> {
  const cache = path.join(projectDir, 'events', 'words.json');
  try {
    return JSON.parse(await fsp.readFile(cache, 'utf8')) as Word[];
  } catch {
    // Not transcribed yet.
  }
  const key = env('FAL_KEY');
  if (!key) throw new Error('Word timings need a FAL_KEY in the .env file.');
  const mic = timeline.tracks.find((track) => track.id === 'creator-mic');
  const voice = timeline.tracks.find((track) => track.id === 'cohost-voice');
  // The creator's laughs and groans are heard in the same pass, so they cost nothing extra.
  const sounds: Sound[] = [];
  const words = [...(mic ? await trackWords(projectDir, mic, 'creator', key, sounds) : []), ...(voice ? await trackWords(projectDir, voice, 'cohost', key) : [])].sort((a, b) => a.startSec - b.startSec);
  await fsp.writeFile(cache, JSON.stringify(words));
  await fsp.writeFile(path.join(projectDir, 'events', 'sounds.json'), JSON.stringify(sounds));
  return words;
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
