import fs from 'node:fs';
import fsp from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { createHash, type Hash } from 'node:crypto';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';

/**
 * One live connection's share of a recording, written into the project as it happens.
 *
 * Everything the engine adds to a recording (the cohost's replies, the reader's lines, the murmurs, and
 * every event) used to sit in memory until the session ended, so an engine crash lost the cohost track
 * and the event log, and a long show needed one buffer as long as the show. Now each connection writes
 * a lane, `lanes/<connectionId>/`:
 *
 * - `audio-NNNNNN.pcm`: the voice audio exactly as it arrived (16-bit mono at 24 kHz), in delivery order,
 *   in chunks of a fixed length (60 s by default). A reply arrives in a burst, faster than it plays, may
 *   be held and started again, and may be cut off later, so the audio is kept as delivered and placed on
 *   the session clock only when the lane is composed (see compose.ts).
 * - `segments.jsonl`: where each reply's audio is in the chunks, its words, and the studio's played, held
 *   and interrupted acknowledgements, each with its sample offset on the session clock, and a `done` line
 *   once all of a cohost reply's sound has arrived.
 * - `events.jsonl`: every event noted for the recording, with the wall-clock time it happened.
 * - `manifest.json`: what is on disk and how to read it (versioned, replaced atomically).
 *
 * Writes are buffered in memory for at most a second (`flushMs`), or less when a burst of audio piles
 * up, and then appended in order: audio first, then the segment lines that point at it, then events.
 * An engine crash therefore loses at most the last second. The journals and the open chunk are synced to
 * the disk at each manifest checkpoint (every `checkpointMs`, when a chunk fills, and when the lane is
 * sealed), so a power cut loses at most what came after the last checkpoint. A chunk is sealed (synced,
 * closed and given its sha256) when it fills, and the last one when the lane is sealed.
 *
 * Memory is bounded: if the disk stops keeping up, audio past `maxPendingBytes` and lines past
 * `maxPendingLines` are dropped, the drop is written down as a gap, and the reply's later audio keeps its
 * place (a dropped piece is journalled as silence of the same length).
 */

export const LANE_VERSION = 1;
const BYTES_PER_SAMPLE = 2;

export interface LaneChunk {
  index: number;
  /** File name inside the lane folder. */
  file: string;
  /** Where it begins in the lane's delivered audio, in samples. */
  startSample: number;
  samples: number;
  bytes: number;
  /** Of its `bytes`, once sealed. */
  sha256: string | null;
  sealed: boolean;
  /** Sealed by recovery rather than by the writer: its length is what was found on disk. */
  recovered?: boolean;
  /** On disk it is shorter than written, or its bytes no longer match the checksum. */
  damaged?: boolean;
}

export interface LaneGap {
  kind: 'audio' | 'events' | 'segments';
  reason: string;
  /** For audio: where the loss sits in the lane's delivered audio, and how long it is. */
  atSample?: number;
  samples?: number;
  /** For journals: how many lines were lost. */
  lines?: number;
  /** When it happened, on the session clock, if known. */
  atSec?: number;
}

export interface ClockDiscontinuity {
  /** On the session clock, by the monotonic clock. */
  atSec: number;
  /** How far the wall clock stepped against the monotonic clock: positive is forwards. */
  stepMs: number;
  /** The wall clock (UTC) just after the step. */
  wallUtc: string;
}

export interface LaneRecovery {
  /** The last checkpoint the writer made before it stopped: what was certainly safe on disk. */
  lastCheckpoint: { count: number; at: string; atSessionSec: number } | null;
  /**
   * The last moment the writer wrote anything down, on the session clock. No event after it is in the
   * lane. Audio arrives faster than it plays, so the recorded voice can reach well past it (audioUntilSec).
   */
  lastDataSec: number | null;
  /** How far the recorded cohost audio reaches on the session clock, where it was played. (Missing from lanes recovered before it was kept.) */
  audioUntilSec?: number | null;
  /**
   * The cohost reply whose sound was still arriving and still playing when the writer stopped, and whose
   * words need clearly more sound than reached the disk: only its first `recordedSec` were recorded, so
   * compose marks it cut, keeping only the words heard in that part.
   */
  cutShort?: { reply: number; recordedSec: number } | null;
  chunks: { kept: number; verified: number; damaged: number[]; keptAfterCheckpointBytes: number };
  events: { lines: number; tornBytes: number; badLines: number };
  segments: { lines: number; tornBytes: number; badLines: number };
  /** Audio the segment journal points at that is not on disk (it is composed as silence). */
  missingAudioSec: number;
  /** Audio on disk that no journal line points at (it arrived after the last journal write). It is kept but cannot be placed. */
  unreferencedAudioSec: number;
  /** In plain words, for the person finishing the recording. */
  note: string;
}

export interface LaneManifest {
  version: typeof LANE_VERSION;
  lane: string;
  /** Connection epoch: 1 for the first lane written into this project, then 2, 3... */
  epoch: number;
  /** The project (capture session) the lane belongs to. */
  project: string;
  /** A show's segment this connection was opened for (show=<id>&segment=<id>); every line composed from the lane says so. */
  segment?: string;
  /**
   * Its writer journals a `done` line for each cohost reply once all of its sound has arrived, so a reply
   * with none was still arriving when the writer stopped. (Missing from lanes written before it was kept:
   * there a crash's cut is judged from the words, see recoverLane.)
   */
  marksDone?: true;
  audio: { format: 's16le'; sampleRate: number; channels: 1; chunkSamples: number };
  clock: {
    /** The session clock's zero: when the camera began recording, as the studio reported it (epoch ms, UTC). */
    sessionStartEpochMs: number;
    sessionStartUtc: string;
    /** When the lane opened, on the engine's wall clock and on the session clock. */
    openedAtEpochMs: number;
    openedAtUtc: string;
    openedAtSessionSec: number;
  };
  files: { events: string; segments: string };
  /** Lines and bytes of each journal written when this checkpoint was made. */
  events: { lines: number; bytes: number };
  segments: { lines: number; bytes: number };
  chunks: LaneChunk[];
  gaps: LaneGap[];
  discontinuities: ClockDiscontinuity[];
  checkpoint: { count: number; at: string; atSessionSec: number };
  sealed: boolean;
  sealedAt?: string;
  /** 'end' or 'finalize' from the writer, 'recovered' when compose found it unsealed and abandoned. */
  endedBy?: string;
  recovered?: LaneRecovery;
}

/** A line of segments.jsonl. `at` is the engine's wall clock (epoch ms) when it happened. */
export type SegmentFact =
  | { kind: 'audio'; reply: number; chunk: number | null; offset: number; bytes: number; at: number }
  | { kind: 'text'; reply: number; text: string; atByte: number; at: number; /** Handed over with its first sound, so atByte is exactly where it begins (see heard.ts). */ timed?: true }
  | { kind: 'played'; reply: number; playedAt: number; again?: true; sample: number; rate: number; at: number }
  | { kind: 'held'; reply: number; sample: number; at: number }
  | { kind: 'cut'; reply: number; heardMs: number; heardSamples: number; at: number }
  /** All of the reply's sound has arrived (`bytes` of it): it was whole, whatever stopped the writer later. */
  | { kind: 'done'; reply: number; bytes: number; at: number };

/** A line of events.jsonl: when (wall clock, epoch ms), the monotonic ms since the lane opened, and what. */
export interface LaneEvent {
  at: number;
  m: number;
  e: Record<string, unknown>;
}

export interface LaneClock {
  /** Wall clock, epoch ms. */
  now(): number;
  /** A monotonic clock in ms (any zero). */
  mono(): number;
}

export const systemClock: LaneClock = { now: () => Date.now(), mono: () => performance.now() };

export interface LaneOptions {
  clock?: LaneClock;
  /** Length of each audio chunk. */
  chunkSeconds?: number;
  /** How often buffered writes go to disk. */
  flushMs?: number;
  /** How often the manifest is replaced (it is also replaced when a chunk fills or a gap is found). */
  checkpointMs?: number;
  /** Audio waiting for the disk beyond this is dropped (and written down as a gap). */
  maxPendingBytes?: number;
  /** Event or segment lines waiting for the disk beyond this are dropped (and written down as a gap). */
  maxPendingLines?: number;
  /** A wall-clock step larger than this against the monotonic clock is recorded as a discontinuity. */
  clockStepMs?: number;
  /** The show segment this connection records, written into the manifest. */
  segment?: string;
}

/** Lanes being written by this process. Compose leaves them alone; one that is not here and not sealed was abandoned. */
const openLanes = new Set<string>();
export const laneIsOpen = (dir: string) => openLanes.has(path.resolve(dir));
/** The writers themselves, so a long run can be watched for what they hold (see openLaneStats). */
const openWriters = new Set<LaneWriter>();
/** What each lane being written now is holding in memory, and the most it has held (scripts/endurance.ts reads this). */
export const openLaneStats = () => [...openWriters].map((writer) => ({ lane: writer.id, ...writer.stats() }));

export const chunkFile = (index: number) => `audio-${String(index).padStart(6, '0')}.pcm`;
const iso = (ms: number) => new Date(ms).toISOString();
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Write JSON so a reader sees the old file or the new one, never half of either. */
export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.tmp`;
  const handle = await fsp.open(tmp, 'w');
  try {
    await handle.writeFile(JSON.stringify(value, null, 2) + '\n');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await renameRetrying(tmp, file);
}

/** On Windows a rename over a file someone has open (a virus scanner, a reader) fails for a moment. */
export async function renameRetrying(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fsp.rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= 20 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw err;
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}

interface ChunkState {
  index: number;
  /** Bytes handed to the lane for this chunk. */
  bytes: number;
  /** Bytes written to the file. */
  flushed: number;
  /** Bytes that failed to write. */
  failed: number;
  full: boolean;
  hash: Hash;
  sha256: string | null;
  sealed: boolean;
  handle: FileHandle | null;
}

export class LaneWriter {
  readonly dir: string;
  readonly id: string;
  private readonly clock: LaneClock;
  private readonly rate = LIVE_SAMPLE_RATE;
  private readonly chunkBytes: number;
  private readonly flushAtBytes: number;
  private readonly maxPendingBytes: number;
  private readonly maxPendingLines: number;
  private readonly checkpointMs: number;
  private readonly clockStepMs: number;
  private readonly manifest: LaneManifest;
  private readonly monoAtOpen: number;
  private readonly timer: NodeJS.Timeout;

  private chunks: ChunkState[] = [];
  private audioQueue: { chunk: number; buf: Buffer }[] = [];
  private pendingBytes = 0;
  private facts: SegmentFact[] = [];
  private eventLines: string[] = [];
  private replyBytes = new Map<number, number>();
  private totalBytes = 0;
  private journals: Record<'events' | 'segments', { handle: FileHandle | null; lines: number; bytes: number }> = {
    events: { handle: null, lines: 0, bytes: 0 },
    segments: { handle: null, lines: 0, bytes: 0 },
  };
  private lastSkew: number;
  private lastCheckpointAt = 0;
  private dirty = true;
  private closed = false;
  private chain: Promise<void> = Promise.resolve();
  private queued: Promise<void> | null = null;
  private sealing: Promise<void> | null = null;
  private highWater = { bytes: 0, lines: 0 };
  private late = 0;

  /**
   * Opens `lanes/<laneId>/` in the project (a suffix is added if that name is taken) and writes its first
   * manifest before anything else, so even a lane that dies at once says whose it was and where its clock starts.
   */
  constructor(projectDir: string, laneId: string, sessionStartEpochMs: number, options: LaneOptions = {}) {
    this.clock = options.clock ?? systemClock;
    this.chunkBytes = Math.max(1, Math.round((options.chunkSeconds ?? 60) * this.rate)) * BYTES_PER_SAMPLE;
    this.flushAtBytes = Math.min(512 * 1024, this.chunkBytes);
    this.maxPendingBytes = options.maxPendingBytes ?? 16 * 1024 * 1024;
    this.maxPendingLines = options.maxPendingLines ?? 20_000;
    this.checkpointMs = options.checkpointMs ?? 5000;
    this.clockStepMs = options.clockStepMs ?? 1000;

    const lanesDir = path.join(projectDir, 'lanes');
    fs.mkdirSync(lanesDir, { recursive: true });
    const base = laneId.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 80) || 'lane';
    let id = base;
    for (let n = 2; fs.existsSync(path.join(lanesDir, id)); n++) id = `${base}-${n}`;
    this.id = id;
    this.dir = path.resolve(lanesDir, id);
    fs.mkdirSync(this.dir);
    // Its epoch follows every lane already in the project.
    let epoch = 1;
    for (const other of fs.readdirSync(lanesDir)) {
      try {
        const seen = JSON.parse(fs.readFileSync(path.join(lanesDir, other, 'manifest.json'), 'utf8')) as Partial<LaneManifest>;
        if (typeof seen.epoch === 'number') epoch = Math.max(epoch, seen.epoch + 1);
      } catch {
        // not a lane, or one with no manifest yet
      }
    }

    const now = this.clock.now();
    this.monoAtOpen = this.clock.mono();
    this.lastSkew = now - this.monoAtOpen;
    this.manifest = {
      version: LANE_VERSION,
      lane: id,
      epoch,
      project: path.basename(path.resolve(projectDir)),
      ...(options.segment ? { segment: options.segment } : {}),
      marksDone: true,
      audio: { format: 's16le', sampleRate: this.rate, channels: 1, chunkSamples: this.chunkBytes / BYTES_PER_SAMPLE },
      clock: {
        sessionStartEpochMs: sessionStartEpochMs,
        sessionStartUtc: iso(sessionStartEpochMs),
        openedAtEpochMs: now,
        openedAtUtc: iso(now),
        openedAtSessionSec: (now - sessionStartEpochMs) / 1000,
      },
      files: { events: 'events.jsonl', segments: 'segments.jsonl' },
      events: { lines: 0, bytes: 0 },
      segments: { lines: 0, bytes: 0 },
      chunks: [],
      gaps: [],
      discontinuities: [],
      checkpoint: { count: 0, at: iso(now), atSessionSec: (now - sessionStartEpochMs) / 1000 },
      sealed: false,
    };
    const file = path.join(this.dir, 'manifest.json');
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(this.manifest, null, 2) + '\n');
    fs.renameSync(`${file}.tmp`, file);
    openLanes.add(this.dir);
    openWriters.add(this);
    this.timer = setInterval(() => void this.flush(), options.flushMs ?? 1000);
    this.timer.unref();
  }

  private get start(): number {
    return this.manifest.clock.sessionStartEpochMs;
  }

  private sessionSec(wallMs: number): number {
    return Math.round(wallMs - this.start) / 1000;
  }

  /** What is waiting in memory, and the most that ever was (for tests and health). */
  stats() {
    return {
      pendingBytes: this.pendingBytes,
      pendingLines: this.facts.length + this.eventLines.length,
      highWaterBytes: this.highWater.bytes,
      highWaterLines: this.highWater.lines,
      chunks: this.chunks.length,
      sealedChunks: this.chunks.filter((chunk) => chunk.sealed).length,
      gaps: this.manifest.gaps.length,
      lateAfterSeal: this.late,
    };
  }

  /** Something happened at `at` (wall clock) / `mono` (monotonic clock). */
  event(at: number, mono: number, entry: Record<string, unknown>): void {
    if (this.closed) return void (this.late += 1);
    this.checkClock(at, mono);
    if (this.facts.length + this.eventLines.length >= this.maxPendingLines) return this.lost('events', 'the disk fell behind', at);
    // Written down as it is now (a caller may change the object later). One that cannot be written as
    // JSON is lost and counted, rather than thrown into the live session that noted it.
    let line: string;
    try {
      line = JSON.stringify({ at, m: round1(mono - this.monoAtOpen), e: entry } satisfies LaneEvent);
    } catch {
      return this.lost('events', 'an event could not be written as JSON', at);
    }
    this.eventLines.push(line);
    this.mark();
  }

  /** More of a reply's audio arrived. */
  audio(reply: number, pcm: Buffer, at: number): void {
    if (this.closed) return void (this.late += 1);
    // Whole samples only.
    let rest = pcm.length % BYTES_PER_SAMPLE ? pcm.subarray(0, pcm.length - (pcm.length % BYTES_PER_SAMPLE)) : pcm;
    if (rest.length === 0) return;
    const before = this.replyBytes.get(reply) ?? 0;
    this.touch(reply, before + rest.length);
    if (this.pendingBytes + rest.length > this.maxPendingBytes) {
      // The disk is not keeping up. Drop this piece, but keep the reply's later audio in its place.
      this.addFact({ kind: 'audio', reply, chunk: null, offset: 0, bytes: rest.length, at });
      this.addGap({ kind: 'audio', reason: 'the disk fell behind', atSample: this.totalBytes / BYTES_PER_SAMPLE, samples: rest.length / BYTES_PER_SAMPLE, atSec: this.sessionSec(at) });
      return;
    }
    while (rest.length > 0) {
      let chunk = this.chunks.at(-1);
      if (!chunk || chunk.full) {
        chunk = { index: this.chunks.length, bytes: 0, flushed: 0, failed: 0, full: false, hash: createHash('sha256'), sha256: null, sealed: false, handle: null };
        this.chunks.push(chunk);
      }
      const take = Math.min(this.chunkBytes - chunk.bytes, rest.length);
      const piece = take === rest.length ? rest : rest.subarray(0, take);
      this.audioQueue.push({ chunk: chunk.index, buf: piece });
      chunk.hash.update(piece);
      this.addFact({ kind: 'audio', reply, chunk: chunk.index, offset: chunk.bytes, bytes: take, at });
      chunk.bytes += take;
      this.totalBytes += take;
      this.pendingBytes += take;
      if (chunk.bytes === this.chunkBytes) {
        chunk.full = true;
        chunk.sha256 = chunk.hash.digest('hex');
      }
      rest = rest.subarray(take);
    }
    this.mark();
    if (this.pendingBytes >= this.flushAtBytes) void this.flush();
  }

  /** Words of a reply. `atByte` is how much of its audio had arrived: the writer hands each sentence over at its first sound. */
  text(reply: number, text: string, at: number, timed = false): void {
    if (this.closed) return void (this.late += 1);
    const atByte = this.replyBytes.get(reply) ?? 0;
    this.touch(reply, atByte);
    const last = this.facts.at(-1);
    if (last?.kind === 'text' && last.reply === reply && last.atByte === atByte) last.text += text;
    else this.addFact({ kind: 'text', reply, text, atByte, at, ...(timed ? { timed: true as const } : {}) });
    this.mark();
  }

  /** The studio began playing a reply at `playedAt` (`again`: after holding it under the creator's voice). */
  played(reply: number, playedAt: number, again: boolean, at: number): void {
    if (this.closed) return void (this.late += 1);
    const sample = Math.round(((playedAt - this.start) / 1000) * this.rate);
    this.addFact({ kind: 'played', reply, playedAt, ...(again ? { again: true as const } : {}), sample, rate: this.rate, at });
    this.mark();
  }

  /** The studio stopped a reply as it began, under the creator's voice; it may start it again. */
  held(reply: number, at: number): void {
    if (this.closed) return void (this.late += 1);
    this.addFact({ kind: 'held', reply, sample: Math.round(((at - this.start) / 1000) * this.rate), at });
    this.mark();
  }

  /** The creator cut a reply off after `heardMs` of it had played. */
  cut(reply: number, heardMs: number, at: number): void {
    if (this.closed) return void (this.late += 1);
    this.addFact({ kind: 'cut', reply, heardMs, heardSamples: Math.round((heardMs / 1000) * this.rate), at });
    this.mark();
  }

  /**
   * All of a cohost reply's sound has arrived. Without this line a crash leaves a reply that was whole
   * looking just like one it cut short. It is written out at once rather than within the second, so a
   * crash just after a reply ends finds it on disk; it follows the reply's audio in the journal, so
   * where it is, so is all of that.
   */
  done(reply: number, at: number): void {
    if (this.closed) return void (this.late += 1);
    this.addFact({ kind: 'done', reply, bytes: this.replyBytes.get(reply) ?? 0, at });
    this.mark();
    void this.flush();
  }

  /** Write out whatever is waiting. Writes run one at a time, in order. */
  flush(): Promise<void> {
    if (this.queued) return this.queued;
    const run = this.chain
      .then(() => {
        this.queued = null;
        return this.drain();
      })
      .catch((err) => console.error(`[recording] lane ${this.id}: ${err instanceof Error ? err.message : err}`));
    this.queued = run;
    this.chain = run;
    return run;
  }

  /** The connection is over: write the rest, seal the last chunk and the manifest. Later calls are ignored. */
  seal(endedBy = 'end'): Promise<void> {
    return (this.sealing ??= (async () => {
      this.closed = true;
      clearInterval(this.timer);
      await this.flush();
      for (const chunk of this.chunks) {
        if (chunk.sealed) continue;
        if (!chunk.full) {
          chunk.full = true;
          chunk.sha256 = chunk.hash.digest('hex');
        }
        await this.sealChunk(chunk);
      }
      for (const journal of Object.values(this.journals)) {
        if (!journal.handle) continue;
        await journal.handle.sync().catch(() => undefined);
        await journal.handle.close().catch(() => undefined);
        journal.handle = null;
      }
      const now = this.clock.now();
      this.manifest.sealed = true;
      this.manifest.sealedAt = iso(now);
      this.manifest.endedBy = endedBy;
      await this.checkpoint(now);
      openLanes.delete(this.dir);
      openWriters.delete(this);
    })());
  }

  private mark(): void {
    const lines = this.facts.length + this.eventLines.length;
    if (lines > this.highWater.lines) this.highWater.lines = lines;
    if (this.pendingBytes > this.highWater.bytes) this.highWater.bytes = this.pendingBytes;
  }

  /** Keep each recent reply's delivered length (for `atByte`); old replies are forgotten so this stays small. */
  private touch(reply: number, bytes: number): void {
    this.replyBytes.delete(reply);
    this.replyBytes.set(reply, bytes);
    if (this.replyBytes.size > 256) this.replyBytes.delete(this.replyBytes.keys().next().value!);
  }

  private addFact(fact: SegmentFact): void {
    const last = this.facts.at(-1);
    // Consecutive audio of one reply into one chunk is one line.
    if (fact.kind === 'audio' && last?.kind === 'audio' && last.reply === fact.reply && last.chunk === fact.chunk && (fact.chunk === null || last.offset + last.bytes === fact.offset)) {
      last.bytes += fact.bytes;
      last.at = fact.at;
      return;
    }
    if (this.facts.length + this.eventLines.length >= this.maxPendingLines) return this.lost('segments', 'the disk fell behind', fact.at);
    this.facts.push(fact);
  }

  private lost(kind: 'events' | 'segments', reason: string, at: number): void {
    const last = this.manifest.gaps.at(-1);
    if (last && last.kind === kind && last.reason === reason) last.lines = (last.lines ?? 0) + 1;
    else this.addGap({ kind, reason, lines: 1, atSec: this.sessionSec(at) });
  }

  private addGap(gap: LaneGap): void {
    this.manifest.gaps.push(gap);
    this.dirty = true;
  }

  /** The wall clock moves with the monotonic one unless someone (or the network time service) sets it. */
  private checkClock(wall: number, mono: number): void {
    const skew = wall - mono;
    const step = skew - this.lastSkew;
    if (Math.abs(step) > this.clockStepMs) {
      const atSec = Math.round(this.manifest.clock.openedAtSessionSec * 1000 + (mono - this.monoAtOpen)) / 1000;
      this.manifest.discontinuities.push({ atSec, stepMs: Math.round(step), wallUtc: iso(wall) });
      this.dirty = true;
    }
    this.lastSkew = skew;
  }

  private async drain(): Promise<void> {
    const audio = this.audioQueue;
    const facts = this.facts;
    const events = this.eventLines;
    this.audioQueue = [];
    this.facts = [];
    this.eventLines = [];

    // Audio before the lines that point at it.
    for (let i = 0; i < audio.length; ) {
      const index = audio[i]!.chunk;
      const bufs: Buffer[] = [];
      let bytes = 0;
      for (; i < audio.length && audio[i]!.chunk === index; i++) {
        bufs.push(audio[i]!.buf);
        bytes += audio[i]!.buf.length;
      }
      const chunk = this.chunks[index]!;
      // At the offset the segment lines were given, so a write that fails leaves a hole there rather
      // than shifting everything after it.
      const position = chunk.flushed + chunk.failed;
      try {
        chunk.handle ??= await fsp.open(path.join(this.dir, chunkFile(index)), 'w');
        await chunk.handle.writev(bufs, position);
        chunk.flushed += bytes;
      } catch (err) {
        chunk.failed += bytes;
        this.addGap({ kind: 'audio', reason: `could not write: ${err instanceof Error ? err.message : err}`, atSample: index * (this.chunkBytes / BYTES_PER_SAMPLE) + position / BYTES_PER_SAMPLE, samples: bytes / BYTES_PER_SAMPLE });
      }
      this.pendingBytes -= bytes;
      if (chunk.full && chunk.flushed + chunk.failed >= chunk.bytes) await this.sealChunk(chunk);
    }
    if (facts.length) await this.append('segments', facts.map((fact) => JSON.stringify(fact)));
    if (events.length) await this.append('events', events);

    const now = this.clock.now();
    this.checkClock(now, this.clock.mono());
    if (this.dirty || now - this.lastCheckpointAt >= this.checkpointMs) await this.checkpoint(now);
  }

  private async append(kind: 'events' | 'segments', lines: string[]): Promise<void> {
    const journal = this.journals[kind];
    const text = lines.join('\n') + '\n';
    try {
      journal.handle ??= await fsp.open(path.join(this.dir, this.manifest.files[kind]), 'a');
      await journal.handle.write(text);
      journal.lines += lines.length;
      journal.bytes += Buffer.byteLength(text);
    } catch (err) {
      this.addGap({ kind, reason: `could not write: ${err instanceof Error ? err.message : err}`, lines: lines.length });
    }
  }

  private async sealChunk(chunk: ChunkState): Promise<void> {
    if (chunk.sealed) return;
    if (chunk.handle) {
      await chunk.handle.sync().catch(() => undefined);
      await chunk.handle.close().catch(() => undefined);
      chunk.handle = null;
    }
    chunk.sealed = true;
    this.dirty = true;
  }

  private async checkpoint(now: number): Promise<void> {
    // What the manifest promises must be on the disk first.
    for (const journal of Object.values(this.journals)) await journal.handle?.sync().catch(() => undefined);
    await this.chunks.at(-1)?.handle?.sync().catch(() => undefined);
    const manifest = this.manifest;
    manifest.events = { lines: this.journals.events.lines, bytes: this.journals.events.bytes };
    manifest.segments = { lines: this.journals.segments.lines, bytes: this.journals.segments.bytes };
    manifest.chunks = this.chunks
      .filter((chunk) => chunk.flushed + chunk.failed > 0 || chunk.sealed)
      // (Across any write that failed: what came after it is still at its place in the file.)
      .map((chunk) => ({
        index: chunk.index,
        file: chunkFile(chunk.index),
        startSample: chunk.index * (this.chunkBytes / BYTES_PER_SAMPLE),
        samples: (chunk.flushed + chunk.failed) / BYTES_PER_SAMPLE,
        bytes: chunk.flushed + chunk.failed,
        sha256: chunk.sealed && chunk.failed === 0 ? chunk.sha256 : null,
        sealed: chunk.sealed,
        ...(chunk.failed > 0 ? { damaged: true } : {}),
      }));
    manifest.checkpoint = { count: manifest.checkpoint.count + 1, at: iso(now), atSessionSec: this.sessionSec(now) };
    try {
      await writeJsonAtomic(path.join(this.dir, 'manifest.json'), manifest);
      this.dirty = false;
      this.lastCheckpointAt = now;
    } catch (err) {
      console.error(`[recording] lane ${this.id}: could not checkpoint its manifest: ${err instanceof Error ? err.message : err}`);
    }
  }
}

/** The manifest of a lane folder, or null. A crash between writing the new one and renaming it leaves only the temporary file. */
export async function readManifest(dir: string): Promise<LaneManifest | null> {
  for (const name of ['manifest.json', 'manifest.json.tmp']) {
    try {
      const manifest = JSON.parse(await fsp.readFile(path.join(dir, name), 'utf8')) as LaneManifest;
      if (manifest.version === LANE_VERSION) return manifest;
    } catch {
      // try the next
    }
  }
  return null;
}

export interface JournalRead {
  lines: number;
  badLines: number;
  /** Bytes after the last complete line: a line being written when the writer stopped. */
  tornBytes: number;
}

/** Read a journal line by line, without holding the file. A torn last line (no newline) is not a line. */
export async function readJournal<T>(file: string, each: (line: T) => void): Promise<JournalRead> {
  const result: JournalRead = { lines: 0, badLines: 0, tornBytes: 0 };
  let size: number;
  try {
    size = (await fsp.stat(file)).size;
  } catch {
    return result;
  }
  if (size === 0) return result;
  // Where the last complete line ends: everything after it is torn.
  const tail = Buffer.alloc(Math.min(size, 64 * 1024));
  let end = size;
  const handle = await fsp.open(file, 'r');
  try {
    for (let at = size; at > 0; ) {
      const from = Math.max(0, at - tail.length);
      await handle.read(tail, 0, at - from, from);
      const newline = tail.subarray(0, at - from).lastIndexOf(0x0a);
      if (newline >= 0) {
        end = from + newline + 1;
        break;
      }
      at = from;
      if (at === 0) end = 0;
    }
  } finally {
    await handle.close();
  }
  result.tornBytes = size - end;
  if (end === 0) return result;
  const lines = readline.createInterface({ input: fs.createReadStream(file, { start: 0, end: end - 1 }), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    try {
      each(JSON.parse(line) as T);
      result.lines += 1;
    } catch {
      result.badLines += 1;
    }
  }
  return result;
}

/** A read buffer handed from one checksum to the next: checking a long show's chunks must not leave a buffer per chunk for the collector. */
/**
 * The least sound a whole run of words can take: 35 ms a letter or digit (stage directions in brackets
 * are not spoken). Speech runs at about 70 ms a letter and a fast voice at about 50, so words with less
 * sound than this were not all recorded: about half of them, or more, never reached the disk.
 */
const FEWEST_MS_PER_LETTER = 35;

/** How long a reply's sound may stop coming in, mid reply, before recovery takes it as having all arrived.
 * A voice sends its sound in a steady stream, with pauses well under this between sentences. */
const STALLED_MS = 2000;

export function fewestMsFor(text: string): number {
  return text.replace(/\[[^\]]*\]/g, '').replace(/[^\p{L}\p{N}]/gu, '').length * FEWEST_MS_PER_LETTER;
}

let spareHashBuffer: Buffer | null = null;

/** sha256 of the first `bytes` bytes of a file, read through one small buffer. */
export async function hashFile(file: string, bytes: number): Promise<string> {
  const hash = createHash('sha256');
  const buffer = spareHashBuffer ?? Buffer.allocUnsafe(256 * 1024);
  spareHashBuffer = null;
  const handle = await fsp.open(file, 'r').catch((err) => {
    spareHashBuffer = buffer;
    throw err;
  });
  try {
    for (let at = 0; at < bytes; ) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, bytes - at), at);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      at += bytesRead;
    }
  } finally {
    await handle.close();
    spareHashBuffer = buffer;
  }
  return hash.digest('hex');
}

/**
 * Seal a lane whose writer stopped without sealing it (the engine died, or was killed): keep every
 * chunk as it is on disk, check the sealed ones against their checksums, take the partly written one up
 * to its last whole sample, and write down what is missing. Nothing on disk is changed but the manifest.
 */
export async function recoverLane(dir: string, manifest: LaneManifest, now = Date.now()): Promise<LaneManifest> {
  const start = manifest.clock.sessionStartEpochMs;
  const chunkSamples = manifest.audio.chunkSamples;
  const known = new Map(manifest.chunks.map((chunk) => [chunk.index, chunk]));
  const names = (await fsp.readdir(dir)).filter((name) => /^audio-\d{6}\.pcm$/.test(name)).sort();
  const chunks: LaneChunk[] = [];
  const damaged: number[] = [];
  let verified = 0;
  let afterCheckpoint = 0;
  for (const name of names) {
    const index = Number(name.slice(6, 12));
    const size = (await fsp.stat(path.join(dir, name))).size;
    const was = known.get(index);
    if (was?.sealed && was.sha256) {
      const bytes = Math.min(was.bytes, size - (size % BYTES_PER_SAMPLE));
      const intact = bytes === was.bytes && (await hashFile(path.join(dir, name), bytes)) === was.sha256;
      if (intact) verified += 1;
      else damaged.push(index);
      chunks.push({ ...was, bytes, samples: bytes / BYTES_PER_SAMPLE, ...(intact ? {} : { damaged: true }) });
      continue;
    }
    // Written after the last seal: keep every whole sample there is.
    const bytes = size - (size % BYTES_PER_SAMPLE);
    afterCheckpoint += Math.max(0, bytes - (was?.bytes ?? 0));
    chunks.push({ index, file: name, startSample: index * chunkSamples, samples: bytes / BYTES_PER_SAMPLE, bytes, sha256: await hashFile(path.join(dir, name), bytes), sealed: true, recovered: true });
  }
  const available = new Map(chunks.map((chunk) => [chunk.index, chunk.bytes]));

  let lastAt = -Infinity;
  let referenced = 0;
  let missing = 0;
  // Each reply's sound and where it was played, by the same rules compose places it by, so the note can
  // say how far the recorded voice reaches and which reply the stop cut short.
  const replies = new Map<number, { bytes: number; playedAt?: number; cutMs?: number; done?: true; text: string; timed: boolean; lastSpan?: { text: string; atByte: number }; soundAt?: number }>();
  const reply = (id: number) => replies.get(id) ?? replies.set(id, { bytes: 0, text: '', timed: false }).get(id)!;
  const segments = await readJournal<SegmentFact>(path.join(dir, manifest.files.segments), (fact) => {
    if (Number.isFinite(fact.at)) lastAt = Math.max(lastAt, fact.at);
    if (fact.kind === 'audio') {
      const state = reply(fact.reply);
      state.bytes += fact.bytes;
      if (Number.isFinite(fact.at)) state.soundAt = Math.max(state.soundAt ?? -Infinity, fact.at);
    } else if (fact.kind === 'text') {
      // (Its words, and its last sentence and where that began in its sound, as compose reads them.)
      const state = reply(fact.reply);
      state.text += fact.text;
      if (fact.timed) state.timed = true;
      if (state.lastSpan && state.lastSpan.atByte === fact.atByte) state.lastSpan.text += fact.text;
      else state.lastSpan = { text: fact.text, atByte: fact.atByte };
    } else if (fact.kind === 'played') {
      const state = reply(fact.reply);
      if (fact.again) state.playedAt = fact.playedAt;
      else state.playedAt ??= fact.playedAt;
    } else if (fact.kind === 'cut') {
      const state = replies.get(fact.reply);
      if (state && state.cutMs === undefined) state.cutMs = fact.heardMs;
    } else if (fact.kind === 'done') reply(fact.reply).done = true;
    if (fact.kind !== 'audio' || fact.chunk === null) return;
    const has = Math.max(0, Math.min(fact.bytes, (available.get(fact.chunk) ?? 0) - fact.offset));
    referenced += has;
    missing += fact.bytes - has;
  });
  const events = await readJournal<LaneEvent>(path.join(dir, manifest.files.events), (event) => {
    if (Number.isFinite(event.at)) lastAt = Math.max(lastAt, event.at);
  });
  const journalBytes = async (name: string, torn: number) => Math.max(0, ((await fsp.stat(path.join(dir, name)).catch(() => null))?.size ?? 0) - torn);
  const onDisk = chunks.reduce((sum, chunk) => sum + chunk.bytes, 0);
  const secOf = (bytes: number) => Math.round((bytes / BYTES_PER_SAMPLE / manifest.audio.sampleRate) * 1000) / 1000;
  const lastDataSec = Number.isFinite(lastAt) ? Math.round(lastAt - start) / 1000 : null;
  const lastCheckpoint = manifest.checkpoint.count > 0 ? manifest.checkpoint : null;

  // Where the recorded voice ends on the session clock: the end of the last reply placed there (cut
  // where the creator cut it, as compose does). It is not when the writer last wrote: a reply arrives
  // several times faster than it plays, so its recorded sound plays on for seconds after that.
  const msOf = (bytes: number) => (bytes / BYTES_PER_SAMPLE / manifest.audio.sampleRate) * 1000;
  let audioUntilMs = -Infinity;
  for (const state of replies.values()) {
    if (state.playedAt === undefined || state.bytes === 0 || state.playedAt < start) continue;
    const whole = msOf(state.bytes);
    const heard = state.cutMs !== undefined && state.cutMs < whole - 50 ? Math.max(0, Math.round((state.cutMs / 1000) * manifest.audio.sampleRate)) / (manifest.audio.sampleRate / 1000) : whole;
    audioUntilMs = Math.max(audioUntilMs, state.playedAt - start + Math.min(whole, heard));
  }
  const audioUntilSec = Number.isFinite(audioUntilMs) ? Math.round(audioUntilMs) / 1000 : null;

  // The reply the stop cut short. Only the last cohost reply can have been still arriving (one streams at
  // a time). A lane whose writer marks each reply done says so exactly when it was whole: one with a done
  // line was, though its sound may still have been playing. The done line is written when the voice says
  // the reply is over, which can be seconds after its last sound (the voice may still be asking its model
  // whether to say more), so a reply without one was not necessarily cut. It is cut if its sound was still
  // arriving when the writer was last known to be alive (nothing showed it alive STALLED_MS after its last
  // sound came in), wherever in it the crash landed, or if its words need clearly more sound than reached
  // the disk (as below). A reply whose sound had stopped coming in well before the crash and whose words
  // all have their sound was whole: it was waiting to be marked done. (A voice that stalled that long in
  // the middle of a reply and was then cut by the crash between sentences is placed whole; all of its
  // recorded sound is placed either way.)
  //
  // A lane written before replies were marked done is judged from what is on disk: the last cohost reply
  // is cut only if its recorded sound was still playing when the writer was last known to be alive (its last line
  // or its last checkpoint, which it writes every few seconds even when idle). That alone is not enough:
  // the sound arrives four to twenty times faster than it plays, so a crash at almost any moment of the
  // last reply's playing finds it still playing though all of it was recorded. So it must also show it was
  // cut: its words must need clearly more sound than reached the disk (the words of its last sentence,
  // where they came with their sound; otherwise all of them, since they run ahead of it). No whole reply
  // is spoken that fast, so a whole one is never taken as cut. A reply the crash cut late in its last
  // sentence, or between sentences, is placed as whole, as before; its recorded sound is all placed anyway.
  // One the creator had already cut is placed as cut by the creator.
  const aliveUntil = Math.max(lastAt, lastCheckpoint ? Date.parse(lastCheckpoint.at) : -Infinity);
  const cohost = [...replies.keys()].filter((id) => id > 0 && id < 1_000_000 && replies.get(id)!.bytes > 0);
  const last = cohost.length ? Math.max(...cohost) : null;
  const lastState = last === null ? null : replies.get(last)!;
  const stillPlaying = !!lastState && lastState.playedAt !== undefined && lastState.playedAt >= start && lastState.cutMs === undefined && Number.isFinite(aliveUntil) && lastState.playedAt + msOf(lastState.bytes) > aliveUntil;
  const wordsOutrunSound = (state: NonNullable<typeof lastState>) =>
    state.timed && state.lastSpan ? msOf(Math.max(0, state.bytes - state.lastSpan.atByte)) < fewestMsFor(state.lastSpan.text) : msOf(state.bytes) < fewestMsFor(state.text);
  const stillArriving = (state: NonNullable<typeof lastState>) => state.soundAt === undefined || !Number.isFinite(aliveUntil) || aliveUntil - state.soundAt < STALLED_MS;
  const crashCut = manifest.marksDone
    ? !!lastState && lastState.playedAt !== undefined && lastState.playedAt >= start && lastState.cutMs === undefined && !lastState.done && (stillArriving(lastState) || wordsOutrunSound(lastState))
    : !!lastState && stillPlaying && wordsOutrunSound(lastState);
  const cutShort = last !== null && lastState && crashCut ? { reply: last, recordedSec: secOf(lastState.bytes) } : null;

  const said: string[] = [`This lane was not sealed: its connection or the engine stopped without finishing it.`];
  if (lastDataSec === null) said.push('Nothing was recorded in it.');
  else if (audioUntilSec !== null && audioUntilSec > lastDataSec) said.push(`It was last written to at ${lastDataSec.toFixed(1)} s on the session clock, and the cohost voice it recorded plays on to ${audioUntilSec.toFixed(1)} s; any event after ${lastDataSec.toFixed(1)} s and any cohost voice after ${audioUntilSec.toFixed(1)} s, until the connection really ended, was not recorded.`);
  else said.push(`It holds what happened up to ${lastDataSec.toFixed(1)} s on the session clock; anything after that, until the connection really ended, was not recorded.`);
  if (cutShort) said.push(`Reply ${cutShort.reply} was still arriving when it stopped: only its first ${cutShort.recordedSec.toFixed(2)} s were recorded, and it is marked cut there.`);
  if (lastCheckpoint) said.push(`Its last checkpoint was at ${lastCheckpoint.atSessionSec.toFixed(1)} s (${lastCheckpoint.at}).`);
  if (missing > 0) said.push(`${secOf(missing).toFixed(2)} s of reply audio it had written down never reached the disk and is silent.`);
  if (onDisk - referenced > 0) said.push(`${secOf(onDisk - referenced).toFixed(2)} s of audio on disk arrived after its last journal line and cannot be placed.`);
  if (damaged.length) said.push(`Chunks ${damaged.join(', ')} do not match their checksums.`);
  if (segments.tornBytes + events.tornBytes > 0) said.push(`A half-written last line (${segments.tornBytes + events.tornBytes} bytes) was left out.`);

  const recovered: LaneManifest = {
    ...manifest,
    chunks,
    events: { lines: events.lines, bytes: await journalBytes(manifest.files.events, events.tornBytes) },
    segments: { lines: segments.lines, bytes: await journalBytes(manifest.files.segments, segments.tornBytes) },
    sealed: true,
    sealedAt: iso(now),
    endedBy: 'recovered',
    recovered: {
      lastCheckpoint,
      lastDataSec,
      audioUntilSec,
      cutShort,
      chunks: { kept: chunks.length, verified, damaged, keptAfterCheckpointBytes: afterCheckpoint },
      events,
      segments,
      missingAudioSec: secOf(missing),
      unreferencedAudioSec: secOf(onDisk - referenced),
      note: said.join(' '),
    },
  };
  await writeJsonAtomic(path.join(dir, 'manifest.json'), recovered);
  return recovered;
}
