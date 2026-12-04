import { randomBytes } from 'node:crypto';
import { compose } from './compose.js';
import { LaneWriter, systemClock, type LaneClock, type LaneOptions } from './lane.js';

export { writePreview } from './compose.js';

export interface SavedRecording {
  projectDir: string;
  cohostVoiceSec: number;
  eventCount: number;
  /** False when the camera recording never finished, so there was no timeline to add to. */
  onTimeline: boolean;
  /** A single watchable file of the whole session (camera, with both voices mixed), or null if it could not be made. */
  preview: string | null;
}

/** What arrived before the session was tied to a project, kept (within limits) until it is. */
type Early =
  | { op: 'event'; at: number; mono: number; entry: Record<string, unknown> }
  | { op: 'audio'; at: number; reply: number; pcm: Buffer }
  | { op: 'text'; at: number; reply: number; text: string; timed?: boolean }
  | { op: 'played'; at: number; reply: number; playedAt: number; again: boolean }
  | { op: 'held'; at: number; reply: number }
  | { op: 'cut'; at: number; reply: number; heardMs: number }
  | { op: 'done'; at: number; reply: number };

/**
 * Whether a capture start a live connection was given is one this machine's clock could have made. It
 * used to have to be within ten minutes of now, which was right for a game opened with its own capture,
 * but a show's later segments (new live connections under one show id, see lifespan.ts) join a capture
 * that began hours before, and every segment opened after a show's tenth minute was refused its
 * recording without a word: its cohost voice and events were never written. A start that old is believed when it is when that capture began (the camera starts just after
 * the capture is created) and not in the future.
 */
export function captureStartBelievable(startedAtEpochMs: number, captureCreatedAt: string, now = Date.now()): boolean {
  if (!Number.isFinite(startedAtEpochMs)) return false;
  if (Math.abs(now - startedAtEpochMs) < 10 * 60_000) return true;
  const created = Date.parse(captureCreatedAt);
  return Number.isFinite(created) && startedAtEpochMs >= created - 60_000 && startedAtEpochMs <= created + 10 * 60_000 && startedAtEpochMs <= now;
}

const EARLY_LINES = 5000;
const EARLY_BYTES = 8 * 1024 * 1024;

/**
 * What a live session adds to a recorded project: the cohost's voice as it
 * was actually heard, and everything that happened, both on the session clock.
 *
 * The session clock starts when the camera starts recording (the studio
 * tells us that instant). The cohost's audio cannot simply be laid on that
 * clock as it arrives, because the voice service sends a whole reply in a
 * burst, faster than it plays, and the creator may cut it off. So each reply
 * is kept as it arrived, and the studio reports when it began to play and how
 * much was heard. Once tied to a project, all of it goes to disk as it happens,
 * into this connection's lane (see lane.ts), and nothing grows in memory with
 * the length of the session. When the connection ends the lane is sealed and
 * the project composed (see compose.ts): silence, with each reply laid in at
 * the moment it was heard and trimmed where it was cut.
 */
export class LiveRecording {
  private lane: LaneWriter | null = null;
  private failed: Error | null = null;
  private project: { dir: string; startEpoch: number } | null = null;
  private saving: Promise<SavedRecording | null> | null = null;
  private early: Early[] = [];
  private earlyBytes = 0;
  private earlyDropped = { lines: 0, bytes: 0 };
  private readonly clock: LaneClock;

  /**
   * `captureGoesOn`, for a segment of a show: whether the capture this connection records into is still
   * being recorded. A segment that ends while it is does not wait for the timeline (see write).
   */
  constructor(private readonly options: LaneOptions & { captureGoesOn?: (dir: string) => boolean } = {}) {
    this.clock = options.clock ?? systemClock;
  }

  get attached(): boolean {
    return this.project !== null;
  }

  /** The project folder this session is recorded into, or null. */
  get dir(): string | null {
    return this.project?.dir ?? null;
  }

  /** This connection's lane folder, once attached. */
  get laneDir(): string | null {
    return this.lane?.dir ?? null;
  }

  /**
   * Tie this live session to a project folder whose camera began recording at `startEpoch`, writing into
   * the lane `laneId` (the connection's id). What came before is written first, at the times it happened.
   */
  attach(dir: string, startEpoch: number, laneId?: string): void {
    if (this.project) return;
    this.project = { dir, startEpoch };
    try {
      this.lane = new LaneWriter(dir, laneId ?? `lane-${this.clock.now().toString(36)}-${randomBytes(3).toString('hex')}`, startEpoch, this.options);
    } catch (err) {
      this.failed = err instanceof Error ? err : new Error(String(err));
      console.error(`[recording] could not open a lane in ${dir}: ${this.failed.message}`);
    }
    const early = this.early;
    this.early = [];
    this.earlyBytes = 0;
    if (!this.lane) return;
    for (const item of early) this.apply(item);
    if (this.earlyDropped.lines || this.earlyDropped.bytes) {
      this.lane.event(this.clock.now(), this.clock.mono(), { type: 'recording-gap', why: 'too much arrived before the recording began', lines: this.earlyDropped.lines, audioBytes: this.earlyDropped.bytes });
    }
  }

  private apply(item: Early): void {
    const lane = this.lane!;
    if (item.op === 'event') lane.event(item.at, item.mono, item.entry);
    else if (item.op === 'audio') lane.audio(item.reply, item.pcm, item.at);
    else if (item.op === 'text') lane.text(item.reply, item.text, item.at, item.timed === true);
    else if (item.op === 'played') lane.played(item.reply, item.playedAt, item.again, item.at);
    else if (item.op === 'held') lane.held(item.reply, item.at);
    else if (item.op === 'done') lane.done(item.reply, item.at);
    else lane.cut(item.reply, item.heardMs, item.at);
  }

  /** Before there is a project, keep a bounded amount (a session that is never recorded must not grow). */
  private keep(item: Early): void {
    if (this.project) return; // attached, but its lane could not be opened
    const bytes = item.op === 'audio' ? item.pcm.length : 0;
    if (this.early.length >= EARLY_LINES || this.earlyBytes + bytes > EARLY_BYTES) {
      this.earlyDropped.lines += 1;
      this.earlyDropped.bytes += bytes;
      return;
    }
    this.early.push(item);
    this.earlyBytes += bytes;
  }

  /** Something happened, now. */
  note(entry: Record<string, unknown>): void {
    const at = this.clock.now();
    const mono = this.clock.mono();
    if (this.lane) this.lane.event(at, mono, entry);
    else this.keep({ op: 'event', at, mono, entry });
  }

  replyAudio(id: number, pcm: Buffer): void {
    const at = this.clock.now();
    if (this.lane) this.lane.audio(id, pcm, at);
    else this.keep({ op: 'audio', at, reply: id, pcm });
  }
  /** `timed`: the words were handed over with their first sound (the chain voice), so where they begin in the reply is exact, and a cut-off is turned into whole sentences heard (see heard.ts). */
  replyText(id: number, delta: string, timed = false): void {
    const at = this.clock.now();
    if (this.lane) this.lane.text(id, delta, at, timed);
    else this.keep({ op: 'text', at, reply: id, text: delta, ...(timed ? { timed } : {}) });
  }
  /** `again`: it was stopped under the creator's voice as it began and has started again; where it starts again is where it is heard. */
  played(id: number, atEpochMs: number, again = false): void {
    const at = this.clock.now();
    if (this.lane) this.lane.played(id, atEpochMs, again, at);
    else this.keep({ op: 'played', at, reply: id, playedAt: atEpochMs, again });
  }
  /** The studio stopped it as it began, under the creator's voice (it may start it again). */
  held(id: number): void {
    const at = this.clock.now();
    if (this.lane) this.lane.held(id, at);
    else this.keep({ op: 'held', at, reply: id });
  }
  cut(id: number, heardMs: number): void {
    const at = this.clock.now();
    if (this.lane) this.lane.cut(id, heardMs, at);
    else this.keep({ op: 'cut', at, reply: id, heardMs });
  }

  /**
   * All of a cohost reply's sound has arrived. A crash after this leaves the reply whole in the record; one
   * before it leaves the reply cut where its recorded sound ends (see recoverLane).
   */
  replyDone(id: number): void {
    const at = this.clock.now();
    if (this.lane) this.lane.done(id, at);
    else this.keep({ op: 'done', at, reply: id });
  }

  /** Write out what is waiting now (the lane does so every second anyway). */
  flush(): Promise<void> {
    return this.lane?.flush() ?? Promise.resolve();
  }

  /** What the lane is holding in memory, and the most it ever held; null before it is attached. */
  stats() {
    return this.lane?.stats() ?? null;
  }

  /** Seal this connection's lane, then write the cohost track and the event log into the project and add them to its timeline. Safe to call twice. */
  save(): Promise<SavedRecording | null> {
    return (this.saving ??= this.write());
  }

  private async write(): Promise<SavedRecording | null> {
    if (!this.project) return null;
    if (!this.lane) throw this.failed ?? new Error('the recording lane could not be opened');
    await this.lane.seal('end');
    // The camera side writes the timeline as the capture finishes, which is usually now: so the voice
    // waits up to 45 s for it. A show's segment that ends while the show's capture goes on would wait the
    // whole 45 s for a timeline that comes only when the show ends, holding one of the two live session
    // places all that time: the endurance run's next segment was refused ("Too many live sessions"). Its
    // lane is sealed; the capture's finish puts it on the timeline (see composeIfBehind).
    const goesOn = this.options.captureGoesOn?.(this.project.dir) === true;
    const { projectDir, cohostVoiceSec, eventCount, onTimeline, preview } = await compose(this.project.dir, { waitForTimelineMs: goesOn ? 0 : 45_000 });
    return { projectDir, cohostVoiceSec, eventCount, onTimeline, preview };
  }
}
