import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Timeline } from '@yapped/shared';
import { projectsDir } from '../config.js';
import type { SessionEvent } from '../render/autoedit.js';
import { sessionUnits, type Moment } from '../render/moments.js';
import { ledgerIn, ledgerLines, type Editorial, type Span } from './evidence.js';
import { buildIndex, longConfig, type LongConfig, type LongIndex } from './long-index.js';
import { archiveChapters, chapterLines, clock, ffmetadata, segmentCandidates, type SegmentCandidate } from './long-segments.js';
import { candidatesOf, realChooser, selectWindows, toBuild, type LongCandidate, type Selection, type WindowChooser } from './long-select.js';

/**
 * The edit of a long recording, start to end, apart from the Shorts' own build and render (which go
 * through produce.ts like any session's).
 *
 * 1. The index (long-index.ts): show, segments, windows, sentences.
 * 2. Choosing, a window at a time, with each window's choice kept (long-select.ts).
 * 3. The candidates for the whole show, the same exchange found twice made one, mostly-the-same ones
 *    linked, and the ones worth building: past the bar, one per exchange.
 * 4. The archive's chapters, and the segments that stand as videos of their own (long-segments.ts).
 * 5. The review queue: every candidate, built or not, with where in the recording it is, why it was
 *    chosen, and what else is mostly the same exchange.
 *
 * Everything is written under `production/long/` in the project, so the studio and a script can read it.
 */

export const LONG_DIR = path.join('production', 'long');

const write = async (file: string, data: unknown) => {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(temp, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
  await fsp.rename(temp, file);
};

export interface LongPick {
  index: LongIndex;
  selection: Selection;
  candidates: LongCandidate[];
  build: Moment[];
}

/**
 * Index a long recording and choose its Shorts a window at a time. Returns the ones to build, and keeps
 * every candidate in `production/long/candidates.json` for the queue. With no model and no chooser
 * given, it says so (as the short picker does) and the show has no moments, which is an answer.
 */
export async function pickLong(opts: {
  projectDir: string;
  timeline: Timeline;
  names: { creator: string; cohost: string };
  count: number;
  channel: string;
  score: (moment: Moment) => number;
  chooser?: { choose: WindowChooser; chooser: string } | null;
  config?: LongConfig;
  showsDir?: string;
  fresh?: boolean;
  log?: (line: string) => void;
}): Promise<LongPick> {
  const { units, events, editorial } = await sessionUnits(opts.projectDir, opts.timeline);
  const index = await buildIndex({ projectDir: opts.projectDir, timeline: opts.timeline, units, events: events as never, editorial, showsDir: opts.showsDir ?? path.join(projectsDir, '_shows'), config: opts.config ?? longConfig() });
  const dir = path.join(opts.projectDir, LONG_DIR);
  await write(path.join(dir, 'index.json'), index);
  const chooser = opts.chooser === undefined ? realChooser() : opts.chooser;
  if (!chooser) throw new Error('Picking moments needs a language-model key (FAL_KEY or OPENROUTER_API_KEY) in the .env file.');
  const selection = await selectWindows({ projectDir: opts.projectDir, index, units, events, editorial, names: opts.names, channel: opts.channel, choose: chooser.choose, chooser: chooser.chooser, fresh: opts.fresh, log: opts.log });
  const candidates = candidatesOf(index, units, selection, opts.timeline, editorial, opts.score);
  await write(path.join(dir, 'candidates.json'), candidates);
  await write(path.join(dir, 'selection.json'), { chooser: chooser.chooser, windows: index.segments.reduce((n, s) => n + s.windows.length, 0), read: selection.read, reused: selection.reused, failed: selection.failed });
  return { index, selection, candidates, build: toBuild(candidates, opts.count).map((c) => c.moment) };
}

/** One thing Joel may choose to post, with the evidence for it. */
export interface QueueEntry {
  id: string;
  kind: 'moment' | 'segment';
  title: string;
  /** proposed: offered for Joel's review. alternative: mostly the same exchange as a proposed one, offered beside it. below-bar: the reviewer would not post it. not-selected: a segment that does not stand alone. */
  status: 'proposed' | 'alternative' | 'below-bar' | 'not-selected';
  /** What may be said about it: offered, never judged entertaining by anything here. */
  evidence: 'awaiting Joel\'s performance review';
  /** Where in the recording it is: segment, windows, the stretches on the session clock, the events inside, and the raw preview to watch them in. */
  source: {
    sessionId: string;
    showId: string | null;
    segmentId: string;
    windows: string[];
    spans: Span[];
    events: string[];
    preview: { file: string; fromSec: number; toSec: number; at: string } | null;
  };
  /** Why it was chosen: the picker's reason, the second reader's marks and note, marks Joel made, what the game observed inside it. */
  rationale: { why: string; review?: Moment['review']; marked?: number; reasons?: string[]; observed: string[] };
  lineage: { sameExchangeAs: { id: string; share: number; note: string }[]; alternativeTo?: string; inSegment?: string; contains?: string[]; editId?: string };
  durationSec: number;
  /** The rendered file, inside the project, once there is one. */
  video?: string;
}

export interface ReviewQueue {
  v: 1;
  sessionId: string;
  showId: string | null;
  /** Set when nothing in the recording is offered: the plain reason, not an error. */
  nothing?: string;
  counts: { proposed: number; alternatives: number; belowBar: number; segments: number; windows: number };
  entries: QueueEntry[];
}

const r2 = (sec: number) => Math.round(sec * 100) / 100;

/** The events inside some stretches, named `<lane>#<seq>` (the exact line of the connection that wrote it), at most a few. */
function eventRefs(events: (SessionEvent & { seq?: number; lane?: string; segment?: string })[], spans: Span[], most = 12): string[] {
  const out: string[] = [];
  for (const event of events) {
    if (out.length >= most) break;
    if (typeof event.seq !== 'number' || !spans.some((s) => event.t >= s.startSec && event.t <= s.endSec)) continue;
    out.push(`${event.lane ?? event.segment ?? 'session'}#${event.seq}`);
  }
  return out;
}

/** The review queue: every candidate and segment, with its evidence and lineage. */
export function reviewQueue(opts: {
  projectDir: string;
  index: LongIndex;
  events: SessionEvent[];
  editorial: Editorial;
  candidates: LongCandidate[];
  segments: SegmentCandidate[];
  built: Map<string, { editId: string; video?: string }>;
  segmentVideos: Map<string, string>;
}): ReviewQueue {
  const sessionId = path.basename(opts.projectDir);
  const preview = fs.existsSync(path.join(opts.projectDir, 'preview.mp4')) ? 'preview.mp4' : null;
  const previewOf = (spans: Span[]) => (preview && spans.length ? { file: preview, fromSec: r2(spans[0]!.startSec), toSec: r2(spans.at(-1)!.endSec), at: `${preview}#t=${r2(spans[0]!.startSec)},${r2(spans.at(-1)!.endSec)}` } : null);
  const segmentOf = (id: string) => opts.segments.find((segment) => segment.selected && segment.moments.includes(id));
  const entries: QueueEntry[] = [];
  for (const c of opts.candidates) {
    const m = c.moment;
    const built = opts.built.get(m.id);
    const inSegment = segmentOf(m.id);
    entries.push({
      id: m.id,
      kind: 'moment',
      title: m.title,
      status: !c.passes ? 'below-bar' : c.alternativeTo ? 'alternative' : 'proposed',
      evidence: "awaiting Joel's performance review",
      source: { sessionId, showId: opts.index.showId, segmentId: m.source?.segmentId ?? 'session', windows: m.source?.windows ?? [], spans: m.beats, events: eventRefs(opts.events as never, m.beats), preview: previewOf(m.beats) },
      rationale: { why: m.why, ...(m.review ? { review: m.review } : {}), ...(m.marked ? { marked: m.marked } : {}), observed: ledgerLines(ledgerIn(opts.editorial.ledger, m.beats)) },
      lineage: {
        sameExchangeAs: c.sameExchangeAs.map((link) => ({ ...link, note: `mostly the same exchange (${Math.round(link.share * 100)}% of the shorter cut is in both)` })),
        ...(c.alternativeTo ? { alternativeTo: c.alternativeTo } : {}),
        ...(inSegment ? { inSegment: inSegment.id } : {}),
        ...(built ? { editId: built.editId } : {}),
      },
      durationSec: r2(m.beats.reduce((sum, b) => sum + b.endSec - b.startSec, 0)),
      ...(built?.video ? { video: built.video } : {}),
    });
  }
  for (const s of opts.segments) {
    if (!s.pieces.length) continue;
    entries.push({
      id: s.id,
      kind: 'segment',
      title: s.title,
      status: s.selected ? 'proposed' : 'not-selected',
      evidence: "awaiting Joel's performance review",
      source: { sessionId, showId: opts.index.showId, segmentId: s.segmentId, windows: opts.index.segments.find((seg) => seg.id === s.segmentId)?.windows.map((w) => w.id) ?? [], spans: s.pieces, events: eventRefs(opts.events as never, s.pieces), preview: previewOf(s.pieces) },
      rationale: { why: s.reasons[0] ?? '', reasons: s.reasons, observed: ledgerLines(ledgerIn(opts.editorial.ledger, s.pieces)).slice(0, 20) },
      lineage: { sameExchangeAs: [], ...(s.moments.length ? { contains: s.moments } : {}) },
      durationSec: s.durationSec,
      ...(opts.segmentVideos.get(s.id) ? { video: opts.segmentVideos.get(s.id) } : {}),
    });
  }
  const order = { proposed: 0, alternative: 1, 'below-bar': 2, 'not-selected': 3 };
  entries.sort((a, b) => order[a.status] - order[b.status]);
  const proposed = entries.filter((e) => e.status === 'proposed');
  const counts = { proposed: proposed.filter((e) => e.kind === 'moment').length, alternatives: entries.filter((e) => e.status === 'alternative').length, belowBar: entries.filter((e) => e.status === 'below-bar').length, segments: proposed.filter((e) => e.kind === 'segment').length, windows: opts.index.segments.reduce((n, s) => n + s.windows.length, 0) };
  const nothing = proposed.length ? undefined : `Nothing in this recording is offered: ${opts.candidates.length ? `${opts.candidates.length} moments were looked at and none cleared the bar` : 'no window had a moment worth proposing'}, and no segment stands as a video of its own.`;
  return { v: 1, sessionId, showId: opts.index.showId, ...(nothing ? { nothing } : {}), counts, entries };
}

/** The archive's chapters, written beside the recording in the three forms they are used in. */
export async function writeArchiveChapters(projectDir: string, index: LongIndex): Promise<{ ok: boolean; count: number }> {
  const dir = path.join(projectDir, LONG_DIR);
  const { chapters, ok } = archiveChapters(index);
  await write(path.join(dir, 'chapters.json'), {
    v: 1,
    title: index.title,
    durationSec: index.durationSec,
    youtube: ok,
    ...(ok ? {} : { why: 'YouTube needs at least three chapters, the first at 0:00 and each at least ten seconds long' }),
    chapters: chapters.map((chapter) => {
      const segment = index.segments.find((s) => Math.abs(s.startSec - chapter.atSec) < 0.01 || (chapter.atSec === 0 && s === index.segments[0]));
      return { ...chapter, clock: clock(chapter.atSec), ...(segment ? { segmentId: segment.id, kind: segment.kind, endSec: segment.endSec, lanes: segment.lanes } : {}) };
    }),
  });
  await write(path.join(dir, 'chapters.txt'), `${chapterLines(chapters)}\n`);
  await write(path.join(dir, 'chapters.ffmeta'), ffmetadata(index.title, chapters, index.durationSec));
  return { ok, count: chapters.length };
}

/** The segments as candidates, the archive's chapters and the queue; the segment videos are rendered by the caller. */
export async function longOutputs(opts: { projectDir: string; timeline: Timeline; index?: LongIndex; showsDir?: string; config?: LongConfig }): Promise<{ index: LongIndex; candidates: LongCandidate[]; segments: SegmentCandidate[]; events: SessionEvent[]; editorial: Editorial }> {
  const { units, events, editorial } = await sessionUnits(opts.projectDir, opts.timeline);
  const index = opts.index ?? (await buildIndex({ projectDir: opts.projectDir, timeline: opts.timeline, units, events: events as never, editorial, showsDir: opts.showsDir ?? path.join(projectsDir, '_shows'), config: opts.config ?? longConfig() }));
  const dir = path.join(opts.projectDir, LONG_DIR);
  await write(path.join(dir, 'index.json'), index);
  let candidates: LongCandidate[] = [];
  try {
    candidates = JSON.parse(await fsp.readFile(path.join(dir, 'candidates.json'), 'utf8')) as LongCandidate[];
  } catch {
    // No moments were chosen (no model): the segments and the chapters stand without them.
  }
  const segments = segmentCandidates(index, units, events, editorial, candidates);
  await write(path.join(dir, 'segments.json'), segments);
  await writeArchiveChapters(opts.projectDir, index);
  return { index, candidates, segments, events, editorial };
}

export async function writeQueue(projectDir: string, queue: ReviewQueue) {
  await write(path.join(projectDir, LONG_DIR, 'queue.json'), queue);
}

/** A long recording's review queue, if it has one. */
export async function queueOf(projectDir: string): Promise<ReviewQueue | null> {
  try {
    return JSON.parse(await fsp.readFile(path.join(projectDir, LONG_DIR, 'queue.json'), 'utf8')) as ReviewQueue;
  } catch {
    return null;
  }
}
