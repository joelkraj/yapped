import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { GameState, LiveEvent, Participation, PresetId, ProgramScene, Rundown, Segment, SegmentKind, ShowState } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';

/**
 * Shows: a rundown of segments, where the show stands, and what actually happened.
 *
 * A show is one capture (the creator's camera and mic, recorded as today) plus a rundown plus any number
 * of live connections, one per segment. This keeps the show's side of it: which segment is on, the
 * revision that stale automation is checked against, and the log. Each show lives in
 * `projects/_shows/<showId>/`: `show.json` (the rundown and the state, rewritten whole on every change)
 * and `log.jsonl` (appended to, never rewritten).
 *
 * A segment only changes at a legal boundary: nobody mid-sentence, the reader not mid-item, and a
 * challenge's game not mid-round. An advance asked for at any other moment waits for the next one.
 * Joel's own moves (skip, extend, reorder, take control, a scene by hand, a mute) are manual overrides:
 * they bump the revision, so anything automatic that was decided at an older revision is dropped
 * instead of carried out late.
 *
 * Nothing here can stop a recording. The capture runs in the studio and does not know shows exist.
 * `ShowState.startedAt` is when the segment on now went live (its time budget runs from there).
 */

const KINDS = new Set<SegmentKind>(['challenge', 'conversation', 'chat', 'break']);
const SCENES = new Set<ProgramScene>(['challenge', 'conversation', 'chat', 'break', 'ending']);
const PARTICIPATIONS = new Set<Participation>(['active', 'occasional', 'listening', 'offstage']);
const PRESETS = new Set<PresetId>(['blind-challenge', 'produced-challenge', 'planned-entertainment']);
export const SHOW_ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const SEGMENT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const DECK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
/** More segments than any show needs; a rundown is something read at a glance. */
const MAX_SEGMENTS = 40;
/** The longest a segment's budget can be: a whole long show. */
const MAX_BUDGET_SEC = 6 * 3600;
/** How long an advance waits on someone mid-sentence before it goes anyway (a missed "done" must not hold a show forever). */
export const SPEECH_WAIT_MS = 20_000;
/** A reader's line is assumed over this long after it began at the longest. */
const READER_MAX_MS = 20_000;
/** Game phases at which a challenge may be left: before its first item, and once it is over. */
const LEAVABLE = new Set(['intro', 'finished']);

/** Where each segment stands. */
export type SegmentStatus = 'pending' | 'current' | 'done' | 'skipped';

export interface SegmentProgress {
  status: SegmentStatus;
  /** Epoch ms it became current and stopped being current. */
  startedAt?: number;
  endedAt?: number;
  /** Seconds added to its budget by hand. */
  extendedSec?: number;
  /** Live connections it has had: a second one is a reconnect. */
  connections?: number;
}

/** An advance waiting for a legal boundary. */
export interface PendingAdvance {
  by: 'creator' | 'automation';
  /** The revision it was asked for at: an automatic one from an older revision is dropped. */
  revision: number;
  at: number;
  /** Go straight to this segment rather than the next one. */
  to?: string;
  /** What it is waiting for, in plain words. */
  waiting?: string;
  /** When it began waiting only on someone speaking (epoch ms): that wait is bounded, the game's is not. */
  speechSince?: number;
}

/** Everything kept for a show. */
export interface ShowRecord {
  v: 1;
  rundown: Rundown;
  state: ShowState;
  /** When the show was made, first went on and ended (epoch ms). */
  createdAt: number;
  begunAt: number | null;
  endedAt: number | null;
  progress: Record<string, SegmentProgress>;
  pending: PendingAdvance | null;
  /** Joel has taken control: nothing automatic happens until he gives it back. */
  controlled: boolean;
  /** A segment whose budget runs out is advanced by itself (at the next legal boundary). Off unless asked for. */
  autoAdvance: boolean;
  /** Rehearsal: the program is recorded, never streamed. On until Joel turns it off. */
  rehearsal: boolean;
  /** The production preset for a challenge segment, by segment id. */
  presets: Record<string, PresetId>;
}

/** What one live connection of a show has shown of where it stands, for the boundary check. */
export interface Liveness {
  showId: string;
  segmentId: string;
  cohostSpeakingSince: number | null;
  creatorSpeakingSince: number | null;
  readerUntil: number;
  game: GameState | null;
  send: (state: ShowState) => void;
}

export interface ShowClock {
  now(): number;
}

/** What a request to the store got: a plain sentence for the studio, and the show as it now stands. */
export interface ShowAnswer {
  ok: boolean;
  said: string;
  show: ShowRecord;
}

export class ShowError extends Error {
  constructor(
    message: string,
    public readonly status = 400,
  ) {
    super(message);
  }
}

/** The input for a new show: a title and its segments, checked one by one. */
export interface NewShow {
  title?: unknown;
  segments?: unknown;
  autoAdvance?: unknown;
  presets?: unknown;
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** A rundown's segments, each checked; anything that is not one of the known values is refused, not guessed at. */
export function readSegments(input: unknown): Segment[] {
  if (!Array.isArray(input) || input.length === 0) throw new ShowError('A show needs at least one segment.');
  if (input.length > MAX_SEGMENTS) throw new ShowError(`A show has at most ${MAX_SEGMENTS} segments.`);
  const seen = new Set<string>();
  return input.map((raw, i) => {
    const s = (raw ?? {}) as Record<string, unknown>;
    const kind = s.kind as SegmentKind;
    if (!KINDS.has(kind)) throw new ShowError(`Segment ${i + 1}: the kind must be challenge, conversation, chat or break.`);
    let id = typeof s.id === 'string' && s.id ? s.id : `${kind}-${i + 1}`;
    if (!SEGMENT_ID.test(id)) throw new ShowError(`Segment ${i + 1}: an id is lower-case letters, digits and dashes.`);
    if (seen.has(id)) id = `${id}-${i + 1}`;
    if (seen.has(id)) throw new ShowError(`Segment ${i + 1}: two segments share the id ${id}.`);
    seen.add(id);
    const scene = (s.scene ?? kind) as ProgramScene;
    if (!SCENES.has(scene)) throw new ShowError(`Segment ${i + 1}: that is not one of the program scenes.`);
    const participation = (s.participation ?? (kind === 'break' ? 'offstage' : 'active')) as Participation;
    if (!PARTICIPATIONS.has(participation)) throw new ShowError(`Segment ${i + 1}: participation is active, occasional, listening or offstage.`);
    const segment: Segment = { id, kind, title: text(s.title, 120) || `${kind[0]!.toUpperCase()}${kind.slice(1)}`, participation, scene };
    if (s.deckId !== undefined && s.deckId !== null && s.deckId !== '') {
      if (typeof s.deckId !== 'string' || !DECK_ID.test(s.deckId)) throw new ShowError(`Segment ${i + 1}: that is not a deck id.`);
      segment.deckId = s.deckId;
    }
    if (s.briefId !== undefined && s.briefId !== null && s.briefId !== '') {
      if (typeof s.briefId !== 'string' || !DECK_ID.test(s.briefId)) throw new ShowError(`Segment ${i + 1}: that is not a brief id.`);
      segment.briefId = s.briefId;
    }
    if (s.budgetSec !== undefined && s.budgetSec !== null && s.budgetSec !== '') {
      const sec = Number(s.budgetSec);
      if (!Number.isFinite(sec) || sec < 10 || sec > MAX_BUDGET_SEC) throw new ShowError(`Segment ${i + 1}: a budget is between 10 seconds and 6 hours.`);
      segment.budgetSec = Math.round(sec);
    }
    return segment;
  });
}

/** A segment's budget with what was added by hand, in seconds, or null for none. */
export function budgetOf(record: ShowRecord, segmentId: string): number | null {
  const segment = record.rundown.segments.find((s) => s.id === segmentId);
  if (!segment?.budgetSec) return null;
  return segment.budgetSec + (record.progress[segmentId]?.extendedSec ?? 0);
}

/**
 * What a segment's game is in the middle of, if leaving now would cut a round in two: a challenge is only
 * left before its first item or once it is over, however long that takes. Null when it may be left.
 */
export function gameWait(connections: Liveness[], kind: SegmentKind | null): string | null {
  if (kind !== 'challenge') return null;
  for (const live of connections) if (live.game && !LEAVABLE.has(live.game.phase)) return 'the round to finish';
  return null;
}

/** Who is mid-line on a segment's live connections, if anyone. Null when nobody is. */
export function speechWait(connections: Liveness[], now: number): string | null {
  for (const live of connections) {
    if (live.cohostSpeakingSince !== null) return 'the cohost to finish its line';
    if (live.readerUntil > now) return 'the reader to finish';
    if (live.creatorSpeakingSince !== null) return 'you to finish what you are saying';
  }
  return null;
}

/**
 * The shows of one projects folder. The engine has one (see show-link.ts); a test makes its own with a
 * folder and a clock of its own.
 */
export function createShows(root: string, clock: ShowClock = { now: () => Date.now() }, hooks: { onScene?: (scene: ProgramScene) => void } = {}) {
  const loaded = new Map<string, ShowRecord>();
  const live = new Set<Liveness>();
  const listeners = new Set<(record: ShowRecord) => void>();

  const dirOf = (showId: string) => {
    if (!SHOW_ID.test(showId)) throw new ShowError('That is not a show id.', 404);
    return path.join(root, showId);
  };

  /** Write the show whole, by way of a file beside it, so a crash leaves the old one or the new one, never half. */
  const save = (record: ShowRecord) => {
    const dir = dirOf(record.rundown.showId);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'show.json');
    const next = `${file}.next`;
    fs.writeFileSync(next, JSON.stringify(record, null, 2));
    fs.renameSync(next, file);
  };

  const log = (record: ShowRecord, entry: Record<string, unknown>) => {
    const line = JSON.stringify({ at: clock.now(), revision: record.state.revision, segmentId: record.state.segmentId, ...entry });
    fs.mkdirSync(dirOf(record.rundown.showId), { recursive: true });
    fs.appendFileSync(path.join(dirOf(record.rundown.showId), 'log.jsonl'), `${line}\n`);
  };

  const get = (showId: string): ShowRecord => {
    const have = loaded.get(showId);
    if (have) return have;
    let record: ShowRecord;
    try {
      record = JSON.parse(fs.readFileSync(path.join(dirOf(showId), 'show.json'), 'utf8')) as ShowRecord;
    } catch (err) {
      if (err instanceof ShowError) throw err;
      throw new ShowError('There is no such show.', 404);
    }
    loaded.set(showId, record);
    return record;
  };

  const connectionsOf = (showId: string) => [...live].filter((one) => one.showId === showId);

  /** Tell every live connection of the show, and every watcher, where it stands now. */
  const told = (record: ShowRecord) => {
    save(record);
    for (const one of connectionsOf(record.rundown.showId)) {
      try {
        one.send({ ...record.state });
      } catch {
        // A connection that cannot be told is on its way out.
      }
    }
    for (const listener of listeners) {
      try {
        listener(record);
      } catch {
        // One watcher that fails does not stop the others.
      }
    }
  };

  const bump = (record: ShowRecord) => {
    record.state.revision += 1;
  };

  const current = (record: ShowRecord) => (record.state.segmentId ? (record.rundown.segments.find((s) => s.id === record.state.segmentId) ?? null) : null);

  /** Put a segment on (or none, which ends the show). Always a change of revision. */
  const putOn = (record: ShowRecord, index: number | null, why: string) => {
    const now = clock.now();
    const was = current(record);
    if (was) {
      const p = (record.progress[was.id] ??= { status: 'pending' });
      if (p.status === 'current') p.status = 'done';
      p.endedAt = now;
      log(record, { type: 'segment-end', ended: was.id, why });
    }
    record.pending = null;
    bump(record);
    const next = index === null ? null : (record.rundown.segments[index] ?? null);
    if (!next) {
      record.state.segmentId = null;
      record.state.segmentIndex = record.rundown.segments.length;
      record.state.scene = 'ending';
      record.endedAt = now;
      log(record, { type: 'show-end', why });
    } else {
      record.state.segmentId = next.id;
      record.state.segmentIndex = index!;
      record.state.startedAt = now;
      record.state.participation = next.participation;
      record.state.scene = next.scene;
      const p = (record.progress[next.id] ??= { status: 'pending' });
      p.status = 'current';
      p.startedAt = now;
      log(record, { type: 'segment-start', started: next.id, kind: next.kind, why });
    }
    hooks.onScene?.(record.state.scene);
  };

  /** The index of the next segment still to be played after the current one (or `to`), or null if none is left. */
  const nextIndex = (record: ShowRecord, to?: string): number | null => {
    if (to) {
      const at = record.rundown.segments.findIndex((s) => s.id === to);
      return at >= 0 && record.progress[to]?.status === 'pending' ? at : null;
    }
    for (let i = Math.max(0, record.state.segmentIndex + 1); i < record.rundown.segments.length; i++) {
      if (record.progress[record.rundown.segments[i]!.id]?.status === 'pending') return i;
    }
    return null;
  };

  /** Carry out the waiting advance if this is a legal boundary. Returns what is still being waited on. */
  const tryPending = (record: ShowRecord): string | null => {
    const pending = record.pending;
    if (!pending) return null;
    if (pending.by === 'automation' && (pending.revision !== record.state.revision || record.controlled)) {
      record.pending = null;
      log(record, { type: 'automation-dropped', why: record.controlled ? 'control was taken' : 'the show changed since it was decided' });
      told(record);
      return null;
    }
    const now = clock.now();
    const onNow = connectionsOf(record.rundown.showId).filter((one) => one.segmentId === record.state.segmentId);
    const game = gameWait(onNow, current(record)?.kind ?? null);
    // Speech is waited on for SPEECH_WAIT_MS at most, counted from when it became the only thing in the way.
    if (game) delete pending.speechSince;
    const speech = game ? null : speechWait(onNow, now);
    if (speech) pending.speechSince ??= now;
    const waiting = game ?? (speech && now - pending.speechSince! < SPEECH_WAIT_MS ? speech : null);
    if (waiting) {
      if (pending.waiting !== waiting) {
        pending.waiting = waiting;
        save(record);
      }
      return waiting;
    }
    putOn(record, nextIndex(record, pending.to), pending.by === 'creator' ? 'advanced' : 'its time was up');
    told(record);
    return null;
  };

  const answer = (record: ShowRecord, ok: boolean, said: string): ShowAnswer => ({ ok, said, show: record });

  const started = (record: ShowRecord) => {
    if (record.state.segmentIndex < 0) throw new ShowError('The show has not begun.', 409);
    if (record.endedAt !== null) throw new ShowError('The show is over.', 409);
  };

  const shows = {
    create(input: NewShow): ShowRecord {
      const title = text(input.title, 120) || 'Show';
      const segments = readSegments(input.segments);
      const presets: Record<string, PresetId> = {};
      if (input.presets && typeof input.presets === 'object') {
        for (const [id, preset] of Object.entries(input.presets as Record<string, unknown>)) {
          if (!segments.some((s) => s.id === id && s.kind === 'challenge')) throw new ShowError(`A preset is only for a challenge segment: ${id} is not one.`);
          if (!PRESETS.has(preset as PresetId)) throw new ShowError(`${String(preset)} is not a preset.`);
          presets[id] = preset as PresetId;
        }
      }
      const now = clock.now();
      const day = new Date(now).toISOString().slice(0, 10);
      const showId = `${day}-${randomBytes(3).toString('hex')}`;
      const record: ShowRecord = {
        v: 1,
        rundown: { v: 1, showId, title, segments },
        state: { showId, segmentId: null, segmentIndex: -1, startedAt: now, revision: 0, participation: segments[0]!.participation, scene: segments[0]!.scene, directionMuted: false, cohostMuted: false },
        createdAt: now,
        begunAt: null,
        endedAt: null,
        progress: Object.fromEntries(segments.map((s) => [s.id, { status: 'pending' as const }])),
        pending: null,
        controlled: false,
        autoAdvance: input.autoAdvance === true,
        rehearsal: true,
        presets,
      };
      loaded.set(showId, record);
      save(record);
      log(record, { type: 'created', title, segments: segments.map((s) => s.id) });
      return record;
    },

    get,

    async list(): Promise<{ showId: string; title: string; createdAt: number; endedAt: number | null; segmentId: string | null }[]> {
      const names = await fsp.readdir(root).catch(() => [] as string[]);
      const out = [];
      for (const name of names) {
        if (!SHOW_ID.test(name)) continue;
        try {
          const record = get(name);
          out.push({ showId: name, title: record.rundown.title, createdAt: record.createdAt, endedAt: record.endedAt, segmentId: record.state.segmentId });
        } catch {
          // A folder that is not a readable show is not listed.
        }
      }
      return out.sort((a, b) => b.createdAt - a.createdAt).slice(0, 50);
    },

    /** What actually happened, oldest first. */
    async history(showId: string): Promise<Record<string, unknown>[]> {
      const raw = await fsp.readFile(path.join(dirOf(showId), 'log.jsonl'), 'utf8').catch(() => '');
      return raw
        .split('\n')
        .filter(Boolean)
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as Record<string, unknown>];
          } catch {
            return [];
          }
        });
    },

    /** Put the first segment on. A show that has begun is left as it is. */
    begin(showId: string): ShowAnswer {
      const record = get(showId);
      if (record.endedAt !== null) throw new ShowError('The show is over.', 409);
      if (record.state.segmentIndex >= 0) return answer(record, true, 'The show is already on.');
      record.begunAt = clock.now();
      log(record, { type: 'begin' });
      putOn(record, nextIndex(record), 'the show began');
      told(record);
      return answer(record, true, `On: ${current(record)?.title ?? 'nothing'}.`);
    },

    /**
     * Go on to the next segment, or to `to`, at the next legal boundary: now if this is one. `by` says
     * whose wish it is; Joel's always replaces an automatic one.
     */
    advance(showId: string, by: 'creator' | 'automation' = 'creator', to?: string): ShowAnswer {
      const record = get(showId);
      started(record);
      if (to !== undefined && nextIndex(record, to) === null) throw new ShowError('That segment is not one still to come.');
      if (by === 'creator') {
        if (record.pending?.by === 'automation') log(record, { type: 'automation-dropped', why: 'replaced by an advance by hand' });
        bump(record);
        record.pending = { by, revision: record.state.revision, at: clock.now(), ...(to ? { to } : {}) };
      } else {
        if (record.controlled) return answer(record, false, 'Control has been taken: nothing automatic happens.');
        if (record.pending) return answer(record, false, 'An advance is already waiting.');
        record.pending = { by, revision: record.state.revision, at: clock.now() };
      }
      log(record, { type: 'advance-asked', by, ...(to ? { to } : {}) });
      const waiting = tryPending(record);
      if (waiting) {
        told(record);
        return answer(record, true, `Waiting for ${waiting}, then on to the next segment.`);
      }
      return answer(record, true, record.endedAt !== null ? 'That was the last segment: the show is over.' : `On: ${current(record)?.title}.`);
    },

    /** Drop an advance that is still waiting. */
    cancelAdvance(showId: string): ShowAnswer {
      const record = get(showId);
      if (!record.pending) return answer(record, true, 'Nothing was waiting.');
      record.pending = null;
      bump(record);
      log(record, { type: 'advance-cancelled' });
      told(record);
      return answer(record, true, 'The advance is called off.');
    },

    /**
     * A proposal from something automatic (the producer, a budget), checked against the revision it was
     * made at: an older one is refused, never carried out late.
     */
    automate(showId: string, revision: number, action: { kind: 'advance' } | { kind: 'scene'; scene: ProgramScene }): ShowAnswer {
      const record = get(showId);
      if (record.controlled) {
        log(record, { type: 'automation-dropped', why: 'control was taken', action: action.kind });
        return answer(record, false, 'Control has been taken: nothing automatic happens.');
      }
      if (revision !== record.state.revision) {
        log(record, { type: 'automation-dropped', why: `made at revision ${revision}, the show is at ${record.state.revision}`, action: action.kind });
        return answer(record, false, 'The show has changed since that was decided.');
      }
      if (action.kind === 'advance') return shows.advance(showId, 'automation');
      if (!SCENES.has(action.scene)) throw new ShowError('That is not one of the program scenes.');
      record.state.scene = action.scene;
      log(record, { type: 'scene', scene: action.scene, by: 'automation' });
      hooks.onScene?.(action.scene);
      told(record);
      return answer(record, true, `The program is on ${action.scene}.`);
    },

    /** Leave a segment out. The one on now is left at once (Joel's call, so it does not wait); one to come is never put on. */
    skip(showId: string, segmentId: string): ShowAnswer {
      const record = get(showId);
      started(record);
      const p = record.progress[segmentId];
      if (!p) throw new ShowError('There is no such segment.', 404);
      if (record.state.segmentId === segmentId) {
        p.status = 'skipped';
        putOn(record, nextIndex(record), 'skipped');
        told(record);
        return answer(record, true, record.endedAt !== null ? 'Skipped. That was the last segment: the show is over.' : `Skipped. On: ${current(record)?.title}.`);
      }
      if (p.status !== 'pending') throw new ShowError('That segment has already been played.');
      p.status = 'skipped';
      bump(record);
      if (record.pending?.to === segmentId) record.pending = null;
      log(record, { type: 'skip', skipped: segmentId });
      told(record);
      return answer(record, true, 'It will be left out.');
    },

    /** Add time to a segment's budget. */
    extend(showId: string, segmentId: string, seconds: number): ShowAnswer {
      const record = get(showId);
      const segment = record.rundown.segments.find((s) => s.id === segmentId);
      if (!segment) throw new ShowError('There is no such segment.', 404);
      if (!Number.isFinite(seconds) || seconds < 10 || seconds > 3600) throw new ShowError('Extend by between 10 seconds and an hour.');
      const p = (record.progress[segmentId] ??= { status: 'pending' });
      if (p.status === 'done' || p.status === 'skipped') throw new ShowError('That segment is over.');
      p.extendedSec = (p.extendedSec ?? 0) + Math.round(seconds);
      bump(record);
      if (record.pending?.by === 'automation') {
        record.pending = null;
        log(record, { type: 'automation-dropped', why: 'the segment was extended' });
      }
      log(record, { type: 'extend', extended: segmentId, seconds: Math.round(seconds) });
      told(record);
      return answer(record, true, `${segment.title} has ${Math.round(seconds)} s more.`);
    },

    /** A new order for the segments still to come. What has been played, and what is on now, stay where they are. */
    reorder(showId: string, ids: unknown): ShowAnswer {
      const record = get(showId);
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) throw new ShowError('Give the segments still to come, in their new order.');
      const segments = record.rundown.segments;
      const fixed = segments.filter((s) => (record.progress[s.id]?.status ?? 'pending') !== 'pending');
      const movable = segments.filter((s) => (record.progress[s.id]?.status ?? 'pending') === 'pending');
      const wanted = ids as string[];
      if (wanted.length !== movable.length || new Set(wanted).size !== wanted.length || !wanted.every((id) => movable.some((s) => s.id === id))) {
        throw new ShowError('Only the segments still to come can be reordered, and each of them once.');
      }
      // Played and current segments keep their places at the front, so segmentIndex still points at the one on now.
      record.rundown.segments = [...fixed, ...wanted.map((id) => movable.find((s) => s.id === id)!)];
      if (record.state.segmentId) record.state.segmentIndex = record.rundown.segments.findIndex((s) => s.id === record.state.segmentId);
      else if (record.state.segmentIndex >= 0 && record.endedAt === null) record.state.segmentIndex = fixed.length - 1;
      bump(record);
      log(record, { type: 'reorder', order: record.rundown.segments.map((s) => s.id) });
      told(record);
      return answer(record, true, 'Reordered.');
    },

    /** Joel takes the show: whatever automation was waiting is dropped, and nothing automatic happens until he gives it back. */
    takeControl(showId: string): ShowAnswer {
      const record = get(showId);
      record.controlled = true;
      bump(record);
      if (record.pending?.by === 'automation') {
        record.pending = null;
        log(record, { type: 'automation-dropped', why: 'control was taken' });
      }
      log(record, { type: 'take-control' });
      told(record);
      return answer(record, true, 'You have control. Nothing automatic happens until you give it back.');
    },

    release(showId: string): ShowAnswer {
      const record = get(showId);
      record.controlled = false;
      bump(record);
      log(record, { type: 'release-control' });
      told(record);
      return answer(record, true, 'Automation is back on.');
    },

    /** The program's scene by hand. */
    scene(showId: string, scene: unknown): ShowAnswer {
      const record = get(showId);
      if (!SCENES.has(scene as ProgramScene)) throw new ShowError('That is not one of the program scenes.');
      record.state.scene = scene as ProgramScene;
      bump(record);
      log(record, { type: 'scene', scene, by: 'creator' });
      hooks.onScene?.(record.state.scene);
      told(record);
      return answer(record, true, `The program is on ${String(scene)}.`);
    },

    participation(showId: string, value: unknown): ShowAnswer {
      const record = get(showId);
      if (!PARTICIPATIONS.has(value as Participation)) throw new ShowError('Participation is active, occasional, listening or offstage.');
      record.state.participation = value as Participation;
      bump(record);
      log(record, { type: 'participation', participation: value });
      told(record);
      return answer(record, true, `The cohost is ${String(value)}.`);
    },

    /** Mute (or unmute) direction or the cohost, as the show sees it. Every mute is a manual override. */
    mute(showId: string, what: 'direction' | 'cohost', muted: boolean): ShowAnswer {
      const record = get(showId);
      if (what === 'direction') record.state.directionMuted = muted;
      else record.state.cohostMuted = muted;
      bump(record);
      if (record.pending?.by === 'automation') {
        record.pending = null;
        log(record, { type: 'automation-dropped', why: 'a mute changed' });
      }
      log(record, { type: 'mute', what, muted });
      told(record);
      return answer(record, true, `${what === 'direction' ? 'Direction' : 'The cohost'} ${muted ? 'muted' : 'back on'}.`);
    },

    /** Rehearsal: recording only, no stream. Turning it off is what lets a broadcast be started at all. */
    rehearsal(showId: string, on: boolean): ShowAnswer {
      const record = get(showId);
      record.rehearsal = on;
      log(record, { type: 'rehearsal', on });
      told(record);
      return answer(record, true, on ? 'Rehearsal: the program is recorded, never streamed.' : 'Rehearsal is off: a broadcast can be started from the preflight.');
    },

    autoAdvance(showId: string, on: boolean): ShowAnswer {
      const record = get(showId);
      record.autoAdvance = on;
      bump(record);
      log(record, { type: 'auto-advance', on });
      told(record);
      return answer(record, true, on ? 'A segment whose time is up moves on by itself at the next good moment.' : 'Segments only move on when you say.');
    },

    /**
     * Look at the clock: a waiting advance whose boundary has come is carried out, and with auto-advance on
     * a segment past its budget asks for one.
     */
    tick() {
      const now = clock.now();
      for (const record of loaded.values()) {
        if (record.endedAt !== null || record.state.segmentIndex < 0) continue;
        if (record.pending) {
          tryPending(record);
          continue;
        }
        const segment = current(record);
        const budget = segment ? budgetOf(record, segment.id) : null;
        if (!segment || budget === null || !record.autoAdvance || record.controlled) continue;
        // The clock of a segment only runs once it has had a live connection: time before Start is not its time.
        if (!record.progress[segment.id]?.connections) continue;
        if (now - record.state.startedAt >= budget * 1000) {
          log(record, { type: 'budget-over', over: segment.id, budgetSec: budget });
          shows.advance(record.rundown.showId, 'automation');
        }
      }
    },

    /**
     * A live connection that says it belongs to a show (`show=<id>&segment=<id>`). It is told where the
     * show stands now and whenever that changes, and what it sends decides when the segment may change. A
     * second connection for the same segment is a reconnect: a new revision, so automation decided before
     * the drop is not carried out after it. Returns the tap for the connection's events and the way to let go.
     */
    attach(showId: string, segmentId: string, send: (state: ShowState) => void): { event(event: LiveEvent): void; detach(): void } {
      const record = get(showId);
      const now = clock.now();
      const one: Liveness = { showId, segmentId, cohostSpeakingSince: null, creatorSpeakingSince: null, readerUntil: 0, game: null, send };
      live.add(one);
      const p = record.progress[segmentId];
      if (p && record.state.segmentId === segmentId) {
        p.connections = (p.connections ?? 0) + 1;
        if (p.connections === 1) {
          // The segment's clock starts when it goes live, not when it was put on.
          record.state.startedAt = now;
          log(record, { type: 'connected', connectedTo: segmentId });
        } else {
          bump(record);
          if (record.pending?.by === 'automation') {
            record.pending = null;
            log(record, { type: 'automation-dropped', why: 'the connection was made again' });
          }
          log(record, { type: 'reconnect', connectedTo: segmentId, connection: p.connections });
        }
        save(record);
      } else {
        // A connection for a segment that is not on (an old tab, a late reopen): it is told where the show is, and changes nothing.
        log(record, { type: 'connected-off-segment', connectedTo: segmentId });
      }
      send({ ...record.state });
      return {
        event(event) {
          const at = clock.now();
          switch (event.type) {
            case 'cohost-start':
              one.cohostSpeakingSince = at;
              break;
            case 'cohost-done':
              one.cohostSpeakingSince = null;
              break;
            case 'you-start':
              one.creatorSpeakingSince = at;
              break;
            case 'you-stop':
            case 'you-text':
              one.creatorSpeakingSince = null;
              break;
            case 'reader': {
              const ms = Math.round(((event.audio.length * 0.75) / (LIVE_SAMPLE_RATE * 2)) * 1000);
              one.readerUntil = at + Math.min(ms, READER_MAX_MS);
              break;
            }
            case 'game':
              one.game = event.state;
              break;
            default:
              return;
          }
          // The moment the connection reaches a boundary, an advance waiting on it goes.
          if (record.pending) tryPending(record);
        },
        detach() {
          if (!live.delete(one)) return;
          log(record, { type: 'disconnected', disconnectedFrom: segmentId });
          // A dropped connection is not a boundary: whatever was automatic is dropped with it (the studio
          // opens the segment again). An advance Joel asked for goes ahead, since nothing is left to cut.
          if (record.pending?.by === 'automation' && record.state.segmentId === segmentId) {
            record.pending = null;
            log(record, { type: 'automation-dropped', why: 'the connection dropped' });
          }
          save(record);
          if (record.pending) tryPending(record);
        },
      };
    },

    /** Be told of every change. Returns a way to stop. */
    subscribe(listener: (record: ShowRecord) => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /** How many live connections a show has open now. */
    connections(showId: string): number {
      return connectionsOf(showId).length;
    },

    /** Forget what is loaded, as a restarted engine would (for tests). */
    forget() {
      loaded.clear();
      live.clear();
    },
  };
  return shows;
}

export type Shows = ReturnType<typeof createShows>;
