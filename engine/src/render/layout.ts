import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { EditDecision, Timeline } from '@yapped/shared';
import { repoRoot } from '../config.js';
import { cameraWasOff, lookAtCamera } from '../episode.js';
import type { SessionEvent } from './autoedit.js';
import { renderSpeakerShort } from './speaker.js';
import { renderStudioShort } from './studio.js';
import { formatOf } from './whole-game.js';

/**
 * Which layout a Short is rendered in.
 *
 * The studio (the creator and the cohost's puppet at one desk, see studio.ts) is what a Short looks like
 * now. The speaker layout is what it falls back to: for a cohost with no puppet or no room, for a game
 * the studio has no board for, and for a camera the creator cannot be cut out of cleanly.
 * `YAPPED_LAYOUT=speaker` asks for the old one outright.
 */

export type Layout = 'studio' | 'speaker';

/** The games the studio draws: the two drafts and the card on the head. The others have boards it does not show. */
const STUDIO_FORMATS = ['blind-auction', 'who-am-i'];

export interface StudioCheck {
  /** The formats of the games in the session's record. */
  formats: string[];
  hasCamera: boolean;
  hasPuppet: boolean;
  hasRoom: boolean;
  /** What YAPPED_LAYOUT asks for, if anything. */
  asked?: string;
}

/** Why a session cannot be rendered in the studio, in plain words, or null when it can. */
export function whyNotStudio(check: StudioCheck): string | null {
  if (check.asked?.trim().toLowerCase() === 'speaker') return 'the speaker layout was asked for';
  if (!check.hasPuppet) return 'this cohost has no puppet';
  if (!check.hasRoom) return 'this cohost has no studio';
  if (!check.hasCamera) return 'the session has no camera';
  if (!check.formats.length) return 'no game was played';
  const other = check.formats.find((format) => !STUDIO_FORMATS.includes(format));
  if (other) return `the studio has no board for ${other}`;
  return null;
}

/** How much of the picture has to be the creator, at least and at most, for a frame of the matte to count as them. */
const PERSON = { least: 0.08, most: 0.85 };
/** The share of frames that may miss before the cut-out is called bad. (0.1 until 2026-12-07; speaker when in doubt since.) */
export const MISSES_ALLOWED = 0.05;

/**
 * Whether a matte is a clean cut-out, from how much of each sampled frame it calls the creator.
 *
 * Measured on the mattes of eight real Shorts (2026-11-24). The clean ones, keyed from a camera that had
 * already blacked its background out, hold 33 to 40 percent from first frame to last. The one from a dim
 * recording, which the model could not read, has a middle of 11 percent and drops to 2: the creator
 * comes and goes. So a frame counts when a person-sized share of it is kept, and the matte is clean
 * when nearly all of its frames count.
 */
export function matteIsClean(coverage: number[]): { clean: boolean; why: string } {
  if (!coverage.length) return { clean: false, why: 'the cut-out is empty' };
  const missed = coverage.filter((share) => share < PERSON.least || share > PERSON.most).length / coverage.length;
  if (missed <= MISSES_ALLOWED) return { clean: true, why: '' };
  const empty = coverage.filter((share) => share < PERSON.least).length >= coverage.filter((share) => share > PERSON.most).length;
  return { clean: false, why: `the creator ${empty ? 'is missing from' : 'could not be told from the room in'} ${Math.round(missed * 100)}% of the cut-out` };
}

/** How much of each key frame of a matte is white, 0 to 1. Key frames only, on one thread: it is a glance, not a render. */
export function matteCoverage(matte: string): Promise<number[]> {
  const SIDE = 64;
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-v', 'error', '-threads', '1', '-skip_frame', 'nokey', '-i', matte, '-vf', `scale=${SIDE}:${SIDE},format=gray`, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', reject);
    child.on('exit', () => {
      const all = Buffer.concat(chunks);
      const out: number[] = [];
      for (let from = 0; from + SIDE * SIDE <= all.length; from += SIDE * SIDE) {
        let sum = 0;
        for (let i = 0; i < SIDE * SIDE; i++) sum += all[from + i]!;
        out.push(sum / (SIDE * SIDE * 255));
      }
      resolve(out);
    });
  });
}

/** Thrown by the studio render when the creator could not be cut out well enough to seat them in the room. */
export class NoCleanCutout extends Error {}

export interface ShortRenderOptions {
  projectDir: string;
  timeline: Timeline;
  edit: EditDecision;
  /** The cohost's name as its folders are named: `personas/<persona>-avatar` and the rest. */
  persona: string;
  soundDir: string;
  say?: (line: string) => void;
}

/**
 * The reason for the speaker layout, made true. Which game was played is read from the `format` the game's
 * events carry, and 7506d8's auction (14 Nov) logged only its budgets and lineups, so its Shorts were said
 * to fall back because "no game was played", of a blind auction played in full, on a camera that was off
 * the whole time. A game the record does hold is never said not to have been played: the reason is the
 * camera, when it was off, or else that the record's game was not read.
 */
export async function trueFallback(reason: string, events: SessionEvent[], cameraOff: () => Promise<boolean>): Promise<string> {
  if (reason !== 'no game was played') return reason;
  const formats = [...new Set(events.filter((event) => event.type === 'game').map(formatOf).filter((format): format is string => !!format))];
  if (!formats.length) return reason;
  if (await cameraOff()) return 'the camera was off for the whole session';
  return `the renderer did not read the ${formats.join(' and ')} game from the session's record`;
}

/** Whether the creator's camera showed only its "camera off" card for the whole session (false when it cannot tell). */
async function cameraOffAll(projectDir: string, timeline: Timeline): Promise<boolean> {
  const cam = timeline.tracks.find((track) => track.id === 'creator-cam');
  if (!cam) return false;
  return cameraWasOff(await lookAtCamera(path.join(projectDir, cam.file), 0, timeline.durationSec, true));
}

/** The session's record, every line that reads. */
async function sessionEvents(projectDir: string, timeline: Timeline): Promise<SessionEvent[]> {
  const text = await fsp.readFile(path.join(projectDir, timeline.events ?? 'events/session.jsonl'), 'utf8').catch(() => '');
  const events: SessionEvent[] = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      events.push(JSON.parse(line) as SessionEvent);
    } catch {
      // A line cut off by a crash: the rest of the record still counts.
    }
  }
  return events;
}

async function gameFormats(projectDir: string, timeline: Timeline): Promise<string[]> {
  const text = await fsp.readFile(path.join(projectDir, timeline.events ?? 'events/session.jsonl'), 'utf8').catch(() => '');
  const formats = new Set<string>();
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const event = JSON.parse(line) as SessionEvent;
      if (event.type === 'game' && typeof event.format === 'string') formats.add(event.format);
    } catch {
      // A line cut off by a crash: the rest of the record still counts.
    }
  }
  return [...formats];
}

/** Render one Short: in the studio when the session allows it, and in the speaker layout when it does not. */
export async function renderShort(opts: ShortRenderOptions): Promise<{ file: string; layout: Layout; fellBack?: string }> {
  const { projectDir, timeline, edit, persona } = opts;
  const say = opts.say ?? (() => undefined);
  const puppetDir = path.join(repoRoot, 'personas', `${persona}-puppet-avatar`);
  const studioDir = path.join(repoRoot, 'personas', `${persona}-studio`);
  const speaker = async (fellBack?: string) => {
    if (fellBack) say(`Speaker layout: ${fellBack}.`);
    const file = await renderSpeakerShort({ projectDir, timeline, edit, shape: 'vertical', avatarDir: path.join(repoRoot, 'personas', `${persona}-avatar`), soundDir: opts.soundDir });
    return { file, layout: 'speaker' as const, ...(fellBack ? { fellBack } : {}) };
  };
  const not = whyNotStudio({
    formats: await gameFormats(projectDir, timeline),
    hasCamera: timeline.tracks.some((track) => track.id === 'creator-cam'),
    hasPuppet: fs.existsSync(puppetDir),
    hasRoom: fs.existsSync(path.join(studioDir, 'plate.png')),
    asked: process.env.YAPPED_LAYOUT,
  });
  if (not) return speaker(await trueFallback(not, await sessionEvents(projectDir, timeline), () => cameraOffAll(projectDir, timeline).catch(() => false)));
  try {
    const file = await renderStudioShort({ projectDir, timeline, edit, shape: 'vertical', avatarDir: puppetDir, studioDir, soundDir: opts.soundDir, say });
    return { file, layout: 'studio' };
  } catch (err) {
    // A studio render that stopped part way may have left half a file, which would be taken for the Short.
    const half = path.join(projectDir, 'edits', edit.id, 'studio.mp4');
    if (fs.existsSync(half)) await fsp.rename(half, path.join(projectDir, 'edits', edit.id, `studio.failed-${Date.now()}.mp4`)).catch(() => undefined);
    return speaker(err instanceof NoCleanCutout ? err.message : `the studio render failed (${err instanceof Error ? err.message : err})`);
  }
}
