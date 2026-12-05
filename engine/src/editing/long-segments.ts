import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Timeline } from '@yapped/shared';
import { cameraOffInEdit, cameraOffSpans, type CameraOffSpan, type Look } from '../episode-edit.js';
import { ffmpeg } from '../ffmpeg.js';
import type { SessionEvent } from '../render/autoedit.js';
import type { Unit } from '../render/moments.js';
import { leftOut, subtract, type Editorial, type Span } from './evidence.js';
import { graphFromFile } from './graph.js';
import { containedIn } from './lineage.js';
import type { IndexSegment, LongIndex } from './long-index.js';
import type { LongCandidate } from './long-select.js';

/**
 * The longer pieces of a long recording: the archive's chapters, and the segments that can stand as
 * videos of their own.
 *
 * The archive is the recording itself, kept whole for re-edits later; what this adds is its chapters,
 * one per segment, written beside it (`production/long/chapters.*`) rather than inside a finished
 * container, so a recording that was never finalised still has them.
 *
 * A segment is offered as a standalone video only when it holds together on its own: long enough to be
 * worth a video and short enough to be one, a challenge that reached its result, a conversation both of
 * them were in, not mostly left out. These are rules, not taste: each offer says which it met, and Joel
 * decides. None offered is an answer too.
 */

export interface Chapter {
  /** On the clock of the video it belongs to. */
  atSec: number;
  title: string;
}

export interface SegmentCandidate {
  id: string;
  segmentId: string;
  title: string;
  segmentKind: string;
  /** The segment's stretch of the session clock, and what of it the video keeps (leave-outs and dead ends taken off). */
  startSec: number;
  endSec: number;
  pieces: Span[];
  durationSec: number;
  selected: boolean;
  /** What it met, or why it is not offered, in plain words. */
  reasons: string[];
  /** On the video's own clock. */
  chapters: Chapter[];
  /** Whether the chapters are ones YouTube accepts (at 0:00, at least three, each at least ten seconds). */
  youtubeChapters: boolean;
  /** Candidate Shorts that are mostly inside it. */
  moments: string[];
}

/** A standalone segment video is at least this long and at most this long. */
export const SEGMENT_MIN_SEC = 120;
export const SEGMENT_MAX_SEC = 3600;

export const clock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * Chapters as YouTube takes them: the first at 0:00, each at least ten seconds after the one before (a
 * later one too close takes the earlier one's place, unless that is the opening), and at least three.
 */
export function youtubeChapters(chapters: Chapter[]): { chapters: Chapter[]; ok: boolean } {
  const out: Chapter[] = [];
  for (const chapter of [...chapters].sort((a, b) => a.atSec - b.atSec)) {
    if (!out.length) {
      out.push({ atSec: 0, title: chapter.title });
      continue;
    }
    if (chapter.atSec - out.at(-1)!.atSec < 10) {
      if (out.length > 1) out[out.length - 1] = { atSec: out.at(-1)!.atSec, title: chapter.title };
      continue;
    }
    out.push(chapter);
  }
  return { chapters: out, ok: out.length >= 3 };
}

/** The chapters as lines for a description: "0:00 Title". */
export const chapterLines = (chapters: Chapter[]) => chapters.map((chapter) => `${clock(chapter.atSec)} ${chapter.title}`).join('\n');

/** The chapters as an ffmpeg metadata file, so they go inside the video too. */
export function ffmetadata(title: string, chapters: Chapter[], durationSec: number): string {
  const esc = (text: string) => text.replace(/[=;#\\\n]/g, (c) => `\\${c}`);
  const lines = [';FFMETADATA1', `title=${esc(title)}`];
  chapters.forEach((chapter, i) => {
    const end = i + 1 < chapters.length ? chapters[i + 1]!.atSec : durationSec;
    lines.push('[CHAPTER]', 'TIMEBASE=1/1000', `START=${Math.round(chapter.atSec * 1000)}`, `END=${Math.round(end * 1000)}`, `title=${esc(chapter.title)}`);
  });
  return `${lines.join('\n')}\n`;
}

/** The archive's chapters: one per segment, on the session clock. */
export function archiveChapters(index: LongIndex): { chapters: Chapter[]; ok: boolean } {
  return youtubeChapters(index.segments.map((segment) => ({ atSec: segment.startSec, title: segment.title })));
}

/** Where a moment of the session clock lands in a video made of `pieces`, or null if it was taken out. */
export function onVideoClock(t: number, pieces: Span[]): number | null {
  let before = 0;
  for (const piece of pieces) {
    if (t < piece.startSec) return null;
    if (t <= piece.endSec) return before + (t - piece.startSec);
    before += piece.endSec - piece.startSec;
  }
  return null;
}

interface GameLine {
  t: number;
  type: string;
  phase?: string;
  round?: number;
  itemNumber?: number;
  item?: string;
}

/** Chapters inside one segment: its rounds or items where the game has them, else its windows, named by the best moment in each. */
function chaptersInside(segment: IndexSegment, pieces: Span[], events: GameLine[], candidates: LongCandidate[]): { chapters: Chapter[]; ok: boolean } {
  const marks: Chapter[] = [];
  let last = 0;
  for (const event of events) {
    if (event.type !== 'game' || event.t < segment.startSec || event.t >= segment.endSec) continue;
    // The result is a chapter of its own; before it, each new round or item is one.
    const finished = event.phase === 'finished';
    const step = finished ? Number.MAX_SAFE_INTEGER : (event.round ?? event.itemNumber ?? 0);
    if (step <= last) continue;
    last = step;
    const at = onVideoClock(event.t, pieces);
    if (at === null) continue;
    marks.push({ atSec: at, title: finished ? 'The result' : event.round !== undefined ? `Round ${step}` : event.item ? `Item ${step}: ${event.item}` : `Item ${step}` });
  }
  if (marks.length >= 2) return youtubeChapters([{ atSec: 0, title: 'The setup' }, ...marks]);
  const byWindow: Chapter[] = [];
  for (const window of segment.windows) {
    const at = onVideoClock(window.n === 1 ? (pieces[0]?.startSec ?? window.startSec) : window.startSec, pieces);
    if (at === null) continue;
    const best = candidates.find((c) => c.passes && c.moment.source?.windows[0] === window.id);
    byWindow.push({ atSec: at, title: best ? best.moment.title : `Part ${byWindow.length + 1}` });
  }
  return youtubeChapters(byWindow);
}

/** Every segment as a possible standalone video, with whether it is offered and why. */
export function segmentCandidates(index: LongIndex, units: Unit[], events: SessionEvent[], editorial: Editorial, candidates: LongCandidate[]): SegmentCandidate[] {
  const out = leftOut(editorial);
  return index.segments.map((segment) => {
    const reasons: string[] = [];
    const said = units.filter((unit) => unit.startSec >= segment.startSec && unit.startSec < segment.endSec);
    // From just before its first word to just after its last: the setting up and packing away go.
    const span = said.length ? { startSec: Math.max(segment.startSec, said[0]!.startSec - 1), endSec: Math.min(segment.endSec, said.at(-1)!.endSec + 1.5) } : { startSec: segment.startSec, endSec: segment.startSec };
    const pieces = subtract([span], out).filter((piece) => piece.endSec - piece.startSec >= 1);
    const durationSec = pieces.reduce((sum, piece) => sum + piece.endSec - piece.startSec, 0);
    const kept = durationSec / Math.max(1, span.endSec - span.startSec);
    const by = (speaker: Unit['speaker']) => said.filter((unit) => unit.speaker === speaker).length;
    const finished = (events as GameLine[]).some((event) => event.type === 'game' && event.phase === 'finished' && event.t >= segment.startSec && event.t < segment.endSec);
    const offstage = segment.participation === 'offstage' || segment.participation === 'listening';

    let selected = true;
    const no = (why: string) => {
      selected = false;
      reasons.push(why);
    };
    if (segment.kind === 'break') no('it is a break');
    if (!said.length) no('nobody says anything in it');
    else {
      if (durationSec < SEGMENT_MIN_SEC) no(`it is ${Math.round(durationSec)} seconds once trimmed, under the ${SEGMENT_MIN_SEC} a video of its own needs`);
      if (durationSec > SEGMENT_MAX_SEC) no(`it is ${Math.round(durationSec / 60)} minutes, over the ${SEGMENT_MAX_SEC / 60} a standalone video is cut to`);
      if (kept < 0.5) no('more than half of it was left out');
      if (segment.kind === 'challenge' && !finished) no('the challenge did not reach its result inside it');
      if (segment.kind !== 'challenge' && !offstage && (by('creator') < 5 || by('cohost') < 5)) no('it is not a conversation: one of them hardly speaks');
    }
    if (selected) {
      reasons.push(segment.kind === 'challenge' ? 'a whole challenge, from its first word to its result' : `a ${segment.kind} with both of them in it (${by('creator')} and ${by('cohost')} sentences)`);
      if (pieces.length > 1) reasons.push(`${pieces.length - 1} stretch${pieces.length > 2 ? 'es' : ''} the creator left out ${pieces.length > 2 ? 'are' : 'is'} cut out of it`);
    }
    const moments = candidates.filter((c) => containedIn(c.moment.beats, pieces)).map((c) => c.moment.id);
    const passing = candidates.filter((c) => c.passes && moments.includes(c.moment.id)).length;
    if (selected && passing) reasons.push(`${passing} of the Shorts that passed the bar are in it`);
    const chapters = chaptersInside(segment, pieces, events as GameLine[], candidates);
    return {
      id: `segment-${segment.id}`,
      segmentId: segment.id,
      title: segment.title,
      segmentKind: segment.kind,
      startSec: segment.startSec,
      endSec: segment.endSec,
      pieces,
      durationSec: Math.round(durationSec * 100) / 100,
      selected,
      reasons,
      chapters: chapters.chapters,
      youtubeChapters: chapters.ok,
      moments,
    };
  });
}

/**
 * How to open a track for the stretch from `from` (on the session clock) for `length` seconds, when the
 * track's own time 0 is at `offsetSec` on that clock: where to seek in it, and how long to hold before it
 * starts if it starts after `from`.
 */
export function openAt(from: number, length: number, offsetSec: number): { args: string[]; delaySec: number } {
  const at = from - offsetSec;
  if (at >= 0) return { args: ['-ss', at.toFixed(3), '-t', length.toFixed(3)], delaySec: 0 };
  return { args: ['-t', Math.max(0.1, length + at).toFixed(3)], delaySec: -at };
}

/**
 * Render one segment: the camera with the creator's mic and the cohost's voice mixed under it, the
 * stretches it keeps joined, and its chapters inside the file. Plain on purpose: the same picture the
 * preview shows, so what is judged is the segment, not a layout.
 *
 * Beside it, `segment.edit.json` says what it plays and where its camera shows no picture (black, the off
 * card, a frozen frame: `cameraOffSpans`, on the video's own clock). Publishing reads that and never
 * approves or sends a segment with any by a rule (publish/camera.ts `longCameraOff`).
 */
export async function renderSegment(opts: { projectDir: string; timeline: Timeline; candidate: SegmentCandidate; outDir: string; log?: (line: string) => void }): Promise<{ file: string; durationSec: number; cameraOff?: SegmentEditFile['cameraOff']['video'] }> {
  const { timeline, candidate } = opts;
  const cam = timeline.tracks.find((track) => track.id === 'creator-cam');
  if (!cam) throw new Error('a segment video needs the camera, and this recording has none');
  const voices = timeline.tracks.filter((track) => track.kind === 'audio');
  if (!voices.length) throw new Error('a segment video needs a voice track, and this recording has none');
  if (!candidate.pieces.length) throw new Error('nothing of the segment is left to show');
  await fsp.mkdir(opts.outDir, { recursive: true });
  const from = candidate.pieces[0]!.startSec;
  const length = candidate.pieces.at(-1)!.endSec - from;
  // Each input is opened at the segment's start, so a segment four hours in is not decoded from the top.
  // Every track, the camera too, is opened at its own offset on the session clock, as render.ts and
  // episode.ts do: a camera that started late is otherwise out of step with the voices by that much.
  const camOpen = openAt(from, length, cam.offsetSec);
  const inputs = [...camOpen.args, '-i', path.join(opts.projectDir, cam.file)];
  const graph: string[] = [];
  voices.forEach((track, i) => {
    const open = openAt(from, length, track.offsetSec);
    inputs.push(...open.args, '-i', path.join(opts.projectDir, track.file));
    // A track that starts after the segment does is placed where it starts.
    graph.push(`[${i + 1}:a]aresample=48000${open.delaySec ? `,adelay=${Math.round(open.delaySec * 1000)}:all=1` : ''}[a${i}]`);
  });
  graph.push(`${voices.map((_, i) => `[a${i}]`).join('')}amix=inputs=${voices.length}:duration=longest:normalize=0,apad[mix]`);
  const n = candidate.pieces.length;
  // A camera that starts after the segment does is held on black until it starts.
  graph.push(`[0:v]scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p${camOpen.delaySec ? `,tpad=start_duration=${camOpen.delaySec.toFixed(3)}:color=black` : ''},split=${n}${candidate.pieces.map((_, i) => `[vin${i}]`).join('')}`);
  graph.push(`[mix]asplit=${n}${candidate.pieces.map((_, i) => `[ain${i}]`).join('')}`);
  candidate.pieces.forEach((piece, i) => {
    const a = (piece.startSec - from).toFixed(3);
    const b = (piece.endSec - from).toFixed(3);
    graph.push(`[vin${i}]trim=start=${a}:end=${b},setpts=PTS-STARTPTS[v${i}]`);
    graph.push(`[ain${i}]atrim=start=${a}:end=${b},asetpts=PTS-STARTPTS[s${i}]`);
  });
  graph.push(`${candidate.pieces.map((_, i) => `[v${i}][s${i}]`).join('')}concat=n=${n}:v=1:a=1[v][a]`);
  const meta = path.join(opts.outDir, 'chapters.ffmeta');
  await fsp.writeFile(meta, ffmetadata(candidate.title, candidate.chapters, candidate.durationSec));
  const metaInput = voices.length + 1;
  const file = path.join(opts.outDir, 'segment.mp4');
  const temp = path.join(opts.outDir, 'segment.part.mp4');
  opts.log?.(`Rendering the segment "${candidate.title}" (${clock(candidate.durationSec)})`);
  await ffmpeg([
    ...inputs,
    '-f', 'ffmetadata', '-i', meta,
    ...(await graphFromFile(graph, path.join(opts.outDir, 'segment.graph.txt'))),
    '-map', '[v]', '-map', '[a]', '-map_metadata', String(metaInput), '-map_chapters', String(metaInput),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', temp,
  ]);
  await fsp.rename(temp, file);
  // Where the camera shows no picture, a look a second over the stretch the segment covers.
  const session = cameraOffSpans(await lookEverySecond(path.join(opts.projectDir, cam.file), cam.offsetSec, from, length));
  const video = cameraOffInEdit(session, candidate.pieces).map(({ atSec, untilSec, kind }) => ({ atSec, untilSec, kind }));
  if (video.length) opts.log?.(`The camera shows no picture for ${Math.round(video.reduce((sum, one) => sum + one.untilSec - one.atSec, 0))} s of "${candidate.title}": ${video.map((one) => `${clock(one.atSec)}-${clock(one.untilSec)}`).join(', ')}`);
  const record: SegmentEditFile = { v: 1, title: candidate.title, pieces: candidate.pieces, durationSec: candidate.durationSec, cameraOff: { session, video } };
  await fsp.writeFile(path.join(opts.outDir, SEGMENT_EDIT_FILE), JSON.stringify(record, null, 2));
  return { file, durationSec: candidate.durationSec, ...(video.length ? { cameraOff: video } : {}) };
}

/** The record written beside a rendered segment video. */
export const SEGMENT_EDIT_FILE = 'segment.edit.json';
export interface SegmentEditFile {
  v: 1;
  title: string;
  /** What it plays, on the session clock. */
  pieces: Span[];
  durationSec: number;
  /** Where the camera shows no picture: on the session clock, and the parts of it the video plays on its own clock. */
  cameraOff: { session: CameraOffSpan[]; video: { atSec: number; untilSec: number; kind: CameraOffSpan['kind'] }[] };
}

/** Looks at the camera once a second over a stretch of the session clock (`offsetSec`: where the camera file starts on it). Nothing when it cannot be read. */
export async function lookEverySecond(file: string, offsetSec: number, fromSec: number, forSec: number): Promise<Look[]> {
  const seek = Math.max(0, fromSec - offsetSec);
  try {
    const { stdout } = await ffmpeg(['-ss', seek.toFixed(3), '-t', forSec.toFixed(3), '-i', file, '-an', '-vf', 'fps=1,scale=160:-2,signalstats,metadata=print:file=-', '-f', 'null', '-']);
    const looks: Look[] = [];
    for (const block of stdout.toString().split(/(?=frame:)/)) {
      const t = Number(/pts_time:([\d.]+)/.exec(block)?.[1]);
      const low = Number(/YLOW=([\d.]+)/.exec(block)?.[1]);
      const high = Number(/YHIGH=([\d.]+)/.exec(block)?.[1]);
      const dif = Number(/YDIF=([\d.]+)/.exec(block)?.[1]);
      const avg = Number(/YAVG=([\d.]+)/.exec(block)?.[1]);
      if ([t, low, high, dif].every(Number.isFinite)) looks.push({ t: offsetSec + seek + t, low, high, dif, ...(Number.isFinite(avg) ? { avg } : {}) });
    }
    return looks;
  } catch {
    return [];
  }
}
