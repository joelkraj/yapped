import path from 'node:path';
import type { Timeline } from '@yapped/shared';
import { loudness } from './avatar.js';
import type { Sound } from './words.js';

/**
 * What the audio and the game say about each sentence of a session, beyond its words.
 *
 * Text alone hides tone, and comedy is mostly tone. Open-source clip pickers that take it seriously
 * listen too (hotclip, podcli, VideoHighlighter). What we can hear well, because each voice is on its
 * own track:
 * - a LAUGH from the creator just after a line: the line before a laugh is the funny one, not the laugh;
 * - a line said much LOUDER than that speaker usually talks (the 0.4 average + 0.6 peak mix from podcli);
 * - a run of FAST back-and-forth, where the two of them trade short lines;
 * - a round being WON there, from the game's own record.
 * Any one of these alone is noisy. Where two or more agree, the line is marked hot.
 */

export interface LineSignals {
  laugh: boolean;
  loud: boolean;
  fast: boolean;
  won: boolean;
}

interface Line {
  speaker: 'creator' | 'cohost';
  startSec: number;
  endSec: number;
  text?: string;
}

const WINDOW = 0.05;
/** A laugh this soon after a line ends (or during its last moment) is a laugh at that line. */
const LAUGH_AFTER = 2.5;
/** This many standard deviations above the speaker's usual level is loud. */
const LOUD_Z = 1.3;
const LOUDER_BY = 1.25;
/** Four changes of speaker inside this many seconds is fast back-and-forth. */
const FAST_SPAN = 7;
const FAST_SWITCHES = 4;
/** A round won this close to a line counts as at that line. */
const WIN_NEAR = 2.5;
const LAUGHS = /laugh|chuckl|giggl|snicker|cackl/;
const LAUGH_WORDS = /^(?:(?:ha|haha+|hah|ha-ha|he|hehe+|heh|lol|lmao|bro)[\s,.!…-]*)+$/i;

/** How loud a stretch of one track is: mostly its peak, which is where shouting and emphasis are. */
function energy(levels: number[], fromSec: number, toSec: number): number | null {
  const from = Math.max(0, Math.floor(fromSec / WINDOW));
  const to = Math.min(levels.length, Math.ceil(toSec / WINDOW));
  if (to - from < 2) return null;
  const part = levels.slice(from, to);
  return 0.4 * (part.reduce((sum, v) => sum + v, 0) / part.length) + 0.6 * Math.max(...part);
}

/** The signals for every line, from loudness already measured (per WINDOW seconds, on each track's own clock). */
export function signalsFor(
  lines: Line[],
  levels: { creator: { values: number[]; offsetSec: number }; cohost: { values: number[]; offsetSec: number } },
  sounds: Sound[],
  wins: number[],
): LineSignals[] {
  // Each speaker against their own usual level: Gremlin's voice and Joel's mic are not comparable.
  const loudOf = lines.map((line) => {
    const track = levels[line.speaker];
    return energy(track.values, line.startSec - track.offsetSec, line.endSec - track.offsetSec);
  });
  const zOf: (number | null)[] = lines.map(() => null);
  for (const speaker of ['creator', 'cohost'] as const) {
    const mine = lines.map((line, i) => (line.speaker === speaker ? loudOf[i] : null)).filter((v): v is number => v !== null);
    if (mine.length < 5) continue;
    const mean = mine.reduce((sum, v) => sum + v, 0) / mine.length;
    const sd = Math.sqrt(mine.reduce((sum, v) => sum + (v - mean) ** 2, 0) / mine.length) || 1;
    lines.forEach((line, i) => {
      // A voice that hardly varies (a synthetic one, say) must not call its tiny wobbles loud: a loud
      // line is also clearly louder than usual in plain terms.
      if (line.speaker === speaker && loudOf[i] !== null && loudOf[i]! > mean * LOUDER_BY) zOf[i] = (loudOf[i]! - mean) / sd;
    });
  }
  // Each laugh belongs to one line: the last one that ended just before it. The creator laughing in the
  // middle of their own line is laughing at what the cohost said before it, so it goes to that line.
  const laughedAt = new Set<number>();
  // The transcriber often writes a laugh as words ("Ha ha."), so a creator line that is nothing but
  // laughing counts as a laugh too.
  const spoken = lines.flatMap((line) => (line.speaker === 'creator' && line.text && LAUGH_WORDS.test(line.text.trim()) ? [{ text: 'laughs', startSec: line.startSec, endSec: line.endSec, speaker: 'creator' as const }] : []));
  for (const sound of [...sounds, ...spoken]) {
    if (sound.speaker !== 'creator' || !LAUGHS.test(sound.text)) continue;
    const at = sound.startSec;
    let owner = -1;
    lines.forEach((line, i) => {
      if (line.endSec - 0.4 <= at && at - line.endSec <= LAUGH_AFTER && (owner < 0 || line.endSec >= lines[owner]!.endSec)) owner = i;
    });
    const inside = lines.findIndex((line) => line.speaker === 'creator' && at > line.startSec + 0.3 && at < line.endSec - 0.3);
    if (inside >= 0) {
      for (let j = inside - 1; j >= 0 && lines[inside]!.startSec - lines[j]!.endSec <= LAUGH_AFTER + 2; j--) {
        if (lines[j]!.speaker === 'cohost') {
          owner = j;
          break;
        }
      }
    }
    if (owner >= 0) laughedAt.add(owner);
  }

  return lines.map((line, i) => {
    const laugh = laughedAt.has(i);
    const near = lines.filter((other) => Math.abs(other.startSec - line.startSec) <= FAST_SPAN / 2);
    let switches = 0;
    for (let j = 1; j < near.length; j++) if (near[j]!.speaker !== near[j - 1]!.speaker) switches += 1;
    return {
      laugh,
      loud: (zOf[i] ?? 0) >= LOUD_Z,
      fast: switches >= FAST_SWITCHES,
      won: wins.some((at) => at >= line.startSec - 0.5 && at - line.endSec <= WIN_NEAR),
    };
  });
}

/** How many signals agree on a line. Two or more is hot. */
export const heat = (s: LineSignals) => Number(s.laugh) + Number(s.loud) + Number(s.fast) + Number(s.won);

/** A short note for the picker's script, or '' when nothing stands out. */
export function signalNote(s: LineSignals, creator: string): string {
  const parts = [s.laugh && `${creator} laughs right after`, s.loud && 'said loud', s.fast && 'fast back-and-forth', s.won && 'round won here'].filter(Boolean);
  if (!parts.length) return '';
  return `   <${heat(s) >= 2 ? 'HOT: ' : ''}${parts.join(', ')}>`;
}

/** Measure both voice tracks' loudness, for signalsFor. */
export async function trackLevels(projectDir: string, timeline: Timeline) {
  const mic = timeline.tracks.find((track) => track.id === 'creator-mic');
  const voice = timeline.tracks.find((track) => track.id === 'cohost-voice');
  const read = async (track: typeof mic) => (track ? { values: await loudness(path.join(projectDir, track.file), WINDOW), offsetSec: track.offsetSec } : { values: [], offsetSec: 0 });
  return { creator: await read(mic), cohost: await read(voice) };
}
