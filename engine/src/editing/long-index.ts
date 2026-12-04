import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Rundown, Segment, SegmentKind, Timeline } from '@yapped/shared';
import type { SessionEvent } from '../render/autoedit.js';
import { pickerGameBeats, type Unit } from '../render/moments.js';
import { ledgerLines, leftOut, markedCount, type Editorial, type Span } from './evidence.js';
import { sha256 } from './stages.js';

/**
 * The map of a long recording, so the edit can work on it a piece at a time.
 *
 * A show is hours long. One prompt over its whole transcript is too long to read well and too dear to
 * repeat, and a new marker would mean reading all of it again. So the recording is indexed in four
 * levels, each pointing into the one below:
 *
 *   show -> segment -> window -> source span
 *
 * - The show is the project, and the rundown it was recorded under (`projects/_shows/<id>/show.json`).
 * - A segment is what the show was doing: a challenge, a conversation, chat, a break. Its stretch of the
 *   session clock comes from the composed event log, where every line a segment's connection wrote is
 *   tagged with that segment (see live/compose.ts). Segments follow each other with no gap: what is said
 *   between two connections belongs to the segment before.
 * - A window is a few minutes of one segment, the most one selection reads. Windows overlap, so a moment
 *   that crosses a window's edge is whole in the next one, and each says which window came before it
 *   and carries the end of it as context it may read but not choose from.
 * - A source span is one sentence: who said it, and where it is on the session clock.
 *
 * Each window has a hash of everything its selection reads (its sentences, the context, the game's
 * account, the marks and the leave-outs). A window whose hash is unchanged keeps the choice made for it
 * last time; a new marker changes only the windows it falls in.
 *
 * An ordinary session (no segments in its log) is one segment, so the same code handles both.
 */

/** Bumped when what a window's hash covers changes, so every window is chosen again. */
export const INDEX_VERSION = '1';

export interface LongConfig {
  /** How much of the session clock one window covers. */
  windowSec: number;
  /** How much of the window before each one repeats at its start (as context, and as choosable lines). */
  overlapSec: number;
}

export const longConfig = (env: NodeJS.ProcessEnv = process.env): LongConfig => {
  const windowSec = Math.max(60, Number(env.YAPPED_LONG_WINDOW_SEC) || 240);
  return { windowSec, overlapSec: Math.min(windowSec / 2, Math.max(0, Number(env.YAPPED_LONG_OVERLAP_SEC) || 60)) };
};

/** A session at least this long, or one recorded as a show, is edited a window at a time. */
export const longAfterSec = (env: NodeJS.ProcessEnv = process.env) => Math.max(60, (Number(env.YAPPED_LONG_AFTER_MIN) || 30) * 60);

export interface IndexWindow {
  id: string;
  segmentId: string;
  /** 1 for a segment's first. */
  n: number;
  /** What may be chosen from: sentences that start in [startSec, endSec). */
  startSec: number;
  endSec: number;
  /** Sentences from here to startSec are shown before the window as context only. */
  contextStartSec: number;
  /** The windows either side, as references: a choice may say "this pays off what was set up there". */
  previous: string | null;
  next: string | null;
  /** The sentences it may choose from, by their number in the whole session's list. */
  units: number[];
  /** The sentences shown before it as context, by number. */
  context: number[];
  /** How many of its sentences fall inside something the creator marked while recording. */
  marked: number;
  /** Seconds of it the creator left out or flagged as a bad take. */
  leftOutSec: number;
  hash: string;
}

export interface IndexSegment {
  id: string;
  kind: SegmentKind;
  title: string;
  deckId?: string;
  participation?: string;
  startSec: number;
  endSec: number;
  /** The live connections that recorded it (a second one is a reconnect). */
  lanes: string[];
  /** Event lines tagged with it. */
  events: number;
  /** How the show's own record says it went, when there is one. */
  status?: string;
  windows: IndexWindow[];
}

export interface LongIndex {
  v: 1;
  sessionId: string;
  showId: string | null;
  title: string;
  durationSec: number;
  config: LongConfig;
  segments: IndexSegment[];
}

/** One line of the composed event log, as the index reads it. */
type IndexEvent = SessionEvent & { segment?: string; lane?: string; seq?: number; show?: string; durationSec?: number; title?: string };

/** The show this recording belongs to: the id its connections were opened with, which the lifespan line names. */
export function showIdOf(events: IndexEvent[]): string | null {
  for (const event of events) if (event.type === 'lifespan' && typeof event.show === 'string') return event.show;
  return null;
}

/** The show's rundown and how each segment went, or null if there is none to read. */
export async function readShow(showsDir: string, showId: string | null): Promise<{ rundown: Rundown; progress: Record<string, { status?: string }> } | null> {
  if (!showId || !/^[a-z0-9][a-z0-9-]{2,63}$/.test(showId)) return null;
  try {
    const record = JSON.parse(await fsp.readFile(path.join(showsDir, showId, 'show.json'), 'utf8')) as { rundown?: Rundown; progress?: Record<string, { status?: string }> };
    return record.rundown ? { rundown: record.rundown, progress: record.progress ?? {} } : null;
  } catch {
    return null;
  }
}

/**
 * The segments in the order they happened, each a stretch of the session clock. The first starts at 0
 * and the last ends with the recording, so every second belongs to exactly one.
 */
export function segmentsOf(events: IndexEvent[], durationSec: number, rundown: Rundown | null, progress: Record<string, { status?: string }> = {}): Omit<IndexSegment, 'windows'>[] {
  const seen = new Map<string, { first: number; lanes: Set<string>; events: number }>();
  for (const event of events) {
    if (typeof event.segment !== 'string') continue;
    const one = seen.get(event.segment) ?? { first: event.t, lanes: new Set<string>(), events: 0 };
    one.first = Math.min(one.first, event.t);
    if (event.lane) one.lanes.add(event.lane);
    one.events++;
    seen.set(event.segment, one);
  }
  const planned = (id: string): Segment | undefined => rundown?.segments.find((segment) => segment.id === id);
  if (!seen.size) {
    // An ordinary session: one segment, a challenge if a game was played in it.
    const game = events.find((event) => event.type === 'game');
    return [{ id: 'session', kind: game ? 'challenge' : 'conversation', title: (game as IndexEvent | undefined)?.title ?? 'The session', startSec: 0, endSec: durationSec, lanes: [], events: events.length }];
  }
  const ordered = [...seen.entries()].sort((a, b) => a[1].first - b[1].first);
  return ordered.map(([id, one], i) => {
    const plan = planned(id);
    return {
      id,
      kind: plan?.kind ?? (events.some((event) => event.segment === id && event.type === 'game') ? 'challenge' : 'conversation'),
      title: plan?.title ?? id,
      ...(plan?.deckId ? { deckId: plan.deckId } : {}),
      ...(plan?.participation ? { participation: plan.participation } : {}),
      startSec: i === 0 ? 0 : one.first,
      endSec: i + 1 < ordered.length ? ordered[i + 1]![1].first : durationSec,
      lanes: [...one.lanes].sort(),
      events: one.events,
      ...(progress[id]?.status ? { status: progress[id]!.status } : {}),
    };
  });
}

const overlapSec = (a: Span, b: Span) => Math.max(0, Math.min(a.endSec, b.endSec) - Math.max(a.startSec, b.startSec));
const r2 = (sec: number) => Math.round(sec * 100) / 100;

/** What the game said happened inside a stretch, as the selection is shown it. */
export function notesIn(events: IndexEvent[], from: number, to: number): string[] {
  return pickerGameBeats(events.filter((event) => event.t >= from - 2 && event.t < to + 2) as SessionEvent[])
    .filter((beat) => beat.t >= from && beat.t < to)
    .map((beat) => `${r2(beat.t)} ${beat.text}`);
}

/** Split each segment into overlapping windows and hash what each one's selection reads. */
export function windowsOf(segment: Omit<IndexSegment, 'windows'>, units: Unit[], events: IndexEvent[], editorial: Editorial, config: LongConfig): IndexWindow[] {
  const step = config.windowSec - config.overlapSec;
  const out: IndexWindow[] = [];
  const out_ = leftOut(editorial);
  // A short last piece is folded into the window before it rather than standing as a window of its own.
  const starts: number[] = [];
  for (let at = segment.startSec; at < segment.endSec; at += step) {
    if (starts.length && segment.endSec - at < config.overlapSec + 15) break;
    starts.push(at);
    if (at + config.windowSec >= segment.endSec) break;
  }
  const ids = starts.map((_, i) => `${segment.id}~w${i + 1}`);
  starts.forEach((startSec, i) => {
    const endSec = i + 1 < starts.length ? Math.min(segment.endSec, startSec + config.windowSec) : segment.endSec;
    const contextStartSec = Math.max(segment.startSec, startSec - config.overlapSec);
    const inside: number[] = [];
    const context: number[] = [];
    units.forEach((unit, n) => {
      if (unit.startSec >= startSec && unit.startSec < endSec) inside.push(n);
      else if (unit.startSec >= contextStartSec && unit.startSec < startSec) context.push(n);
    });
    const span = { startSec, endSec };
    const marked = markedCount(inside.map((n) => units[n]!), editorial.marks);
    const leftOutSec = out_.reduce((sum, one) => sum + overlapSec(span, one), 0);
    // Everything the selection of this window reads, and nothing else: the version of the index, the
    // segment it is in, its sentences and context (words and times), the game's account and the ledger
    // inside it, and the marks and leave-outs that touch it.
    const line = (n: number) => `${units[n]!.speaker}|${r2(units[n]!.startSec)}|${r2(units[n]!.endSec)}|${units[n]!.text}|${markedCount([units[n]!], editorial.marks) ? 'M' : ''}`;
    const hash = sha256(
      JSON.stringify({
        v: INDEX_VERSION,
        segment: [segment.id, segment.kind, segment.title],
        span: [r2(startSec), r2(endSec), r2(contextStartSec)],
        units: inside.map(line),
        context: context.map(line),
        notes: notesIn(events, contextStartSec, endSec),
        ledger: ledgerLines(editorial.ledger.filter((entry) => entry.atSec >= contextStartSec && entry.atSec < endSec)),
        out: out_.filter((one) => overlapSec({ startSec: contextStartSec, endSec }, one) > 0).map((one) => [r2(one.startSec), r2(one.endSec)]),
      }),
    ).slice(0, 32);
    out.push({ id: ids[i]!, segmentId: segment.id, n: i + 1, startSec: r2(startSec), endSec: r2(endSec), contextStartSec: r2(contextStartSec), previous: ids[i - 1] ?? null, next: ids[i + 1] ?? null, units: inside, context, marked, leftOutSec: r2(leftOutSec), hash });
  });
  return out;
}

/** The whole index of one recording, built from its composed log, its sentences and its show's rundown. */
export async function buildIndex(opts: { projectDir: string; timeline: Timeline; units: Unit[]; events: IndexEvent[]; editorial: Editorial; showsDir: string; config?: LongConfig }): Promise<LongIndex> {
  const config = opts.config ?? longConfig();
  const showId = showIdOf(opts.events);
  const show = await readShow(opts.showsDir, showId);
  const segments = segmentsOf(opts.events, opts.timeline.durationSec, show?.rundown ?? null, show?.progress ?? {}).map((segment) => ({ ...segment, windows: windowsOf(segment, opts.units, opts.events, opts.editorial, config) }));
  return { v: 1, sessionId: path.basename(opts.projectDir), showId, title: show?.rundown.title ?? segments[0]?.title ?? 'The session', durationSec: opts.timeline.durationSec, config, segments };
}

/** Whether a recording is edited as a long one: it was recorded as a show, or it is long. */
export function isLong(events: object[], durationSec: number, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.YAPPED_LONG === 'off') return false;
  return events.some((event) => typeof (event as { segment?: unknown }).segment === 'string') || durationSec >= longAfterSec(env);
}
