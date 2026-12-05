import fs from 'node:fs';
import fsp from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { Timeline } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { ffmpeg } from '../ffmpeg.js';
import { heardOf, type Heard } from './heard.js';
import { chunkFile, hashFile, laneIsOpen, readJournal, readManifest, recoverLane, renameRetrying, type ClockDiscontinuity, type LaneEvent, type LaneGap, type LaneManifest, type LaneRecovery, type SegmentFact } from './lane.js';

const BYTES_PER_SECOND = LIVE_SAMPLE_RATE * 2;

/**
 * Mix the session down to one file to watch: the camera picture with the
 * creator's mic and the cohost's voice, each placed by its timeline offset.
 * It is a quick check that everything lines up, not an edit.
 */
export async function writePreview(dir: string, timeline: Timeline): Promise<string | null> {
  const cam = timeline.tracks.find((track) => track.id === 'creator-cam');
  const voices = timeline.tracks.filter((track) => track.kind === 'audio');
  if (!cam || voices.length === 0) return null;
  const out = path.join(dir, 'preview.mp4');
  const inputs = ['-i', path.join(dir, cam.file)];
  const filters: string[] = [];
  voices.forEach((track, i) => {
    inputs.push('-i', path.join(dir, track.file));
    // A positive offset means the track starts later on the session clock; a negative one means its start is trimmed.
    const place = track.offsetSec >= 0 ? `adelay=${Math.round(track.offsetSec * 1000)}:all=1` : `atrim=start=${(-track.offsetSec).toFixed(3)},asetpts=PTS-STARTPTS`;
    filters.push(`[${i + 1}:a]aresample=48000,${place}[a${i}]`);
  });
  filters.push(`${voices.map((_, i) => `[a${i}]`).join('')}amix=inputs=${voices.length}:duration=longest:normalize=0[mix]`);
  try {
    await ffmpeg(['-y', ...inputs, '-filter_complex', filters.join(';'), '-map', '0:v', '-map', '[mix]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-t', timeline.durationSec.toFixed(3), '-movflags', '+faststart', out]);
    return out;
  } catch {
    return null;
  }
}

export interface ComposeOptions {
  /** How long to wait for the camera side to write timeline.json (it can land a few seconds after the voice ends). */
  waitForTimelineMs?: number;
  /** Write preview.mp4 once the cohost track is on the timeline. */
  preview?: boolean;
  /**
   * An unsealed lane that this process is not writing is taken for abandoned (and recovered) only once its
   * last checkpoint is at least this old: a newer one may belong to a connection that is still open.
   */
  staleAfterMs?: number;
  /** How much of the track is mixed at a time. */
  windowSeconds?: number;
  /** Check every sealed chunk against its checksum before using it. */
  verify?: boolean;
}

export interface ComposedLane {
  id: string;
  epoch: number;
  endedBy: string | null;
  events: number;
  replies: number;
  placed: number;
  gaps: LaneGap[];
  discontinuities: ClockDiscontinuity[];
  /** Chunks whose bytes do not match their checksum (used as they are). */
  damagedChunks: number[];
  /** Placed audio that was not on disk and went in as silence. */
  missingAudioSec: number;
  /** Set when the lane was abandoned and sealed by recovery: what survived and what is missing. */
  recovered: LaneRecovery | null;
}

export interface ComposeResult {
  projectDir: string;
  cohostVoiceSec: number;
  eventCount: number;
  onTimeline: boolean;
  preview: string | null;
  lanes: ComposedLane[];
  /** Lanes left out because they may still be recording. */
  skipped: { id: string; why: string }[];
}

interface Piece {
  chunk: number | null;
  offset: number;
  bytes: number;
}

interface ReplyState {
  pieces: Piece[];
  bytes: number;
  text: string;
  /** Each run of its words and how much of its sound had arrived before it (one sentence each, from the chain voice). */
  spans: { text: string; atByte: number }[];
  /** Its words came with their first sound, so the spans say exactly where each sentence begins (see heard.ts). */
  timed: boolean;
  playedAt?: number;
  cutMs?: number;
  /** All of its sound arrived (a `done` line): no crash cut it short. */
  done: boolean;
  heldSamples: number[];
  playedAgain: number;
}

interface LoadedLane {
  dir: string;
  manifest: LaneManifest;
  /** Bytes usable in each chunk file. */
  available: Map<number, number>;
  damaged: number[];
  replies: Map<number, ReplyState>;
  missingBytes: number;
}

interface Placement {
  lane: LoadedLane;
  order: number;
  reply: number;
  startByte: number;
  length: number;
  text: string;
  cut: boolean;
  /** Cut short by a crash rather than by the creator (see recoverLane). */
  byCrash: boolean;
  /** The words the cut landed in, heard only in part (not in `text`). */
  partial: string | null;
  /** Sentence by sentence, for a reply whose words came with their sound. */
  heard: Heard | null;
  state: ReplyState;
  cursor: { index: number; base: number };
}

const composing = new Map<string, Promise<unknown>>();

/**
 * Build the project's `tracks/cohost-voice.wav` (24 kHz mono 16-bit) and `events/session.jsonl` from
 * every sealed lane, and put them on its timeline. These are the same files the recording has always
 * ended with, so produce.ts and the renderers read them as before; an ordinary session is one lane.
 *
 * The track is mixed a window at a time from the lanes' chunk files, so the whole timeline is never in
 * memory: a five-hour show needs the same few hundred kilobytes as a five-minute one. Where voices
 * overlap they are added, in the order the replies were first heard of, exactly as the old end-of-session
 * save did (the reader and the cohost both survive an overlap).
 *
 * Composing again gives the same files, so it is safe to run whenever a lane is sealed or recovered. An
 * unsealed lane this process is not writing, with no checkpoint for `staleAfterMs`, was abandoned by a
 * crash: it is recovered first (see recoverLane) and what it is missing is reported. A project with no
 * lanes (recorded before lanes existed) is left as it is.
 */
export function compose(projectDir: string, options: ComposeOptions = {}): Promise<ComposeResult> {
  const key = path.resolve(projectDir);
  const waits = (options.waitForTimelineMs ?? 0) > 0;
  if (waits) waitingForTimeline.set(key, (waitingForTimeline.get(key) ?? 0) + 1);
  const run = (composing.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => composeNow(projectDir, options));
  composing.set(key, run);
  void run
    .finally(() => {
      if (composing.get(key) === run) composing.delete(key);
      if (waits) waitingForTimeline.set(key, (waitingForTimeline.get(key) ?? 1) - 1);
    })
    .catch(() => undefined);
  return run;
}

/** Projects with a compose queued or running that will put the voice on the timeline once the camera side writes it. */
const waitingForTimeline = new Map<string, number>();

/**
 * The capture has just written its timeline (finishSession): put the cohost's voice on it, unless a
 * compose is already waiting for that timeline to do so. Without this, the voice was on the timeline
 * only if a live connection was waiting for it at that moment: a show whose segments had all ended
 * (they no longer wait, see LiveRecording.write), or a capture whose camera took more than the 45 s a
 * connection waits to be cut (a long show's remux can), finished with no cohost on its timeline.
 */
export async function composeIfBehind(projectDir: string): Promise<ComposeResult | null> {
  if ((waitingForTimeline.get(path.resolve(projectDir)) ?? 0) > 0) return null;
  const lanesDir = path.join(projectDir, 'lanes');
  for (const entry of await fsp.readdir(lanesDir, { withFileTypes: true }).catch(() => [])) {
    if (entry.isDirectory() && (await readManifest(path.join(lanesDir, entry.name)))?.sealed) return compose(projectDir);
  }
  return null;
}

async function composeNow(dir: string, options: ComposeOptions): Promise<ComposeResult> {
  const lanesDir = path.join(dir, 'lanes');
  const skipped: ComposeResult['skipped'] = [];
  const lanes: LoadedLane[] = [];
  const entries = await fsp.readdir(lanesDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const laneDir = path.join(lanesDir, entry.name);
    let manifest = await readManifest(laneDir);
    if (!manifest) {
      skipped.push({ id: entry.name, why: 'it has no manifest' });
      continue;
    }
    if (!manifest.sealed) {
      if (laneIsOpen(laneDir)) {
        skipped.push({ id: manifest.lane, why: 'it is still recording' });
        continue;
      }
      const age = Date.now() - Date.parse(manifest.checkpoint.at);
      if (age < (options.staleAfterMs ?? 30_000)) {
        skipped.push({ id: manifest.lane, why: `it was checkpointed ${Math.round(age / 1000)} s ago and may still be recording` });
        continue;
      }
      manifest = await recoverLane(laneDir, manifest);
    }
    lanes.push(await loadLane(laneDir, manifest, options.verify ?? true));
  }
  const empty: ComposeResult = { projectDir: dir, cohostVoiceSec: 0, eventCount: 0, onTimeline: false, preview: null, lanes: [], skipped };
  if (lanes.length === 0) return empty;
  lanes.sort((a, b) => a.manifest.clock.openedAtEpochMs - b.manifest.clock.openedAtEpochMs || a.manifest.epoch - b.manifest.epoch || a.manifest.lane.localeCompare(b.manifest.lane));
  const several = lanes.length > 1;

  // Lay each reply that was actually played onto the session clock (as the old end-of-session save did).
  const placements: Placement[] = [];
  for (const lane of lanes) {
    const startEpoch = lane.manifest.clock.sessionStartEpochMs;
    for (const [id, reply] of lane.replies) {
      if (reply.playedAt === undefined || reply.bytes === 0) continue;
      const startSec = (reply.playedAt - startEpoch) / 1000;
      if (startSec < 0) continue;
      const cut = reply.cutMs !== undefined && reply.cutMs < (reply.bytes / BYTES_PER_SECOND) * 1000 - 50;
      const heardBytes = cut ? Math.max(0, Math.round((reply.cutMs! / 1000) * LIVE_SAMPLE_RATE)) * 2 : reply.bytes;
      const length = Math.min(reply.bytes, heardBytes);
      // If it was cut, keep the words that were heard: whole sentences, where the words came with their
      // sound (see heard.ts); otherwise roughly the share of the words that matches the share of the sound.
      const ms = (bytes: number) => (bytes / BYTES_PER_SECOND) * 1000;
      const heard = reply.timed ? heardOf(reply.spans.map((span) => ({ text: span.text, atMs: ms(span.atByte) })), ms(reply.bytes), cut ? reply.cutMs! : ms(reply.bytes), { wholeWithinMs: 50 }) : null;
      const share = length / reply.bytes;
      const startByte = Math.round(startSec * LIVE_SAMPLE_RATE) * 2;
      if (!cut && !reply.done && lane.manifest.recovered?.cutShort?.reply === id) {
        // The crash cut this reply short (see recoverLane; one whose sound all arrived never is): all of what reached the disk is placed, and
        // it is marked cut there, with only the words heard in it, as an interrupted reply is. How long
        // it was going to be is unknown, so the share of its sound cannot be taken; its words are taken
        // by where they arrived in its sound instead, as still arriving (`open`): every run of words
        // whose sound had finished is heard, and the last is only cut part way, its end never recorded.
        const crashed = heardOf(reply.spans.map((span) => ({ text: span.text, atMs: ms(span.atByte) })), ms(reply.bytes), ms(reply.bytes), { open: true });
        // (Placed sentence by sentence only when the words came with their sound: other voices' words run ahead of or behind it.)
        placements.push({ lane, order: placements.length, reply: id, startByte, length: reply.bytes, text: crashed.text, cut: true, byCrash: true, partial: crashed.partial?.text ?? null, heard: reply.timed ? crashed : null, state: reply, cursor: { index: 0, base: 0 } });
        continue;
      }
      // A voice that hands its words over a sentence at a time sends each without a space before it, so
      // the reply's words ran its sentences together ("before the door.One dollar?", 34 of 41 replies on
      // 25 Nov): a sentence's stop run into a capital gets its space back.
      const said = reply.text.replace(/([a-z0-9][.!?]+["”')\]]*)(?=["“]?[A-Z])/g, '$1 ');
      const text = !cut ? said.trim() : heard ? heard.text : said.slice(0, said.lastIndexOf(' ', Math.floor(said.length * share)) + 1).trim();
      placements.push({ lane, order: placements.length, reply: id, startByte, length, text, cut, byCrash: false, partial: cut ? (heard?.partial?.text ?? null) : null, heard, state: reply, cursor: { index: 0, base: 0 } });
    }
  }
  const dataBytes = placements.reduce((end, p) => Math.max(end, p.startByte + p.length), 0);

  await fsp.mkdir(path.join(dir, 'tracks'), { recursive: true });
  await mixTrack(path.join(dir, 'tracks', 'cohost-voice.wav'), placements, dataBytes, options.windowSeconds ?? 10);

  // One line per thing that happened, in order, timed on the session clock. With more than one lane each
  // line says whose it was (reply numbers and seq start again with each connection).
  const round = (sec: number) => Math.round(sec * 1000) / 1000;
  const lines: { t: number; line: string }[] = [];
  for (const lane of lanes) {
    const startEpoch = lane.manifest.clock.sessionStartEpochMs;
    await readJournal<LaneEvent>(path.join(lane.dir, lane.manifest.files.events), ({ at, e }) => {
      const line = { t: round((at - startEpoch) / 1000), ...e, ...(several ? { lane: lane.manifest.lane } : {}), ...(lane.manifest.segment ? { segment: lane.manifest.segment } : {}) };
      lines.push({ t: line.t, line: JSON.stringify(line) });
    });
  }
  for (const p of placements) {
    // (A sentence the cut landed in is not in `text`: it is named apart, as cut part way.)
    const line = { t: round(p.startByte / BYTES_PER_SECOND), type: p.reply < 0 ? 'reader-line' : 'cohost-reply', reply: p.reply, durationSec: round(p.length / BYTES_PER_SECOND), cut: p.cut, text: p.text, ...(p.partial ? { cutPartWay: p.partial } : {}), ...(p.byCrash ? { cutByCrash: true } : {}), ...(several ? { lane: p.lane.manifest.lane } : {}), ...(p.lane.manifest.segment ? { segment: p.lane.manifest.segment } : {}) };
    lines.push({ t: line.t, line: JSON.stringify(line) });
  }
  const sorted = lines.filter((line) => line.t >= 0).sort((a, b) => a.t - b.t);
  await fsp.mkdir(path.join(dir, 'events'), { recursive: true });
  await writeLines(path.join(dir, 'events', 'session.jsonl'), sorted.map((line) => line.line));

  // Where each placed voice sits and what of it was heard, for whoever needs more than the mix.
  await writeLines(
    path.join(lanesDir, 'placed.jsonl'),
    placements.map((p) => {
      const startSample = p.startByte / 2;
      // Each sentence where it sits on the session clock, and whether it was heard, for a reply whose words came with their sound.
      const sentences = p.heard?.sentences.map((sentence) => ({ text: sentence.text.trim(), startSample: startSample + Math.round((sentence.fromMs / 1000) * LIVE_SAMPLE_RATE), samples: Math.round(((sentence.toMs - sentence.fromMs) / 1000) * LIVE_SAMPLE_RATE), heard: sentence.heard }));
      return JSON.stringify({ lane: p.lane.manifest.lane, reply: p.reply, kind: p.reply < 0 ? 'reader' : p.reply >= 1_000_000 ? 'murmur' : 'cohost', rate: LIVE_SAMPLE_RATE, startSample, samples: p.length / 2, deliveredSamples: p.state.bytes / 2, fromSec: round(startSample / LIVE_SAMPLE_RATE), toSec: round((startSample + p.length / 2) / LIVE_SAMPLE_RATE), cut: p.cut, ...(p.byCrash ? { cutByCrash: true } : {}), ...(p.state.heldSamples.length ? { heldAtSec: p.state.heldSamples.map((sample) => round(sample / LIVE_SAMPLE_RATE)) } : {}), ...(p.state.playedAgain ? { playedAgain: p.state.playedAgain } : {}), ...(sentences ? { sentences } : {}) });
    }),
  );

  const cohostVoiceSec = dataBytes / BYTES_PER_SECOND;
  const composed: ComposedLane[] = lanes.map((lane) => ({
    id: lane.manifest.lane,
    epoch: lane.manifest.epoch,
    endedBy: lane.manifest.endedBy ?? null,
    events: lane.manifest.events.lines,
    replies: lane.replies.size,
    placed: placements.filter((p) => p.lane === lane).length,
    gaps: lane.manifest.gaps,
    discontinuities: lane.manifest.discontinuities,
    damagedChunks: lane.damaged,
    missingAudioSec: round(lane.missingBytes / BYTES_PER_SECOND),
    recovered: lane.manifest.recovered ?? null,
  }));
  await writeLines(path.join(lanesDir, 'composed.json'), [JSON.stringify({ cohostVoiceSec, eventCount: sorted.length, lanes: composed, skipped }, null, 2)]);

  // The camera side writes timeline.json when it finishes; that can take a few seconds after we get here.
  const timelineFile = path.join(dir, 'timeline.json');
  let onTimeline = false;
  let preview: string | null = null;
  const wait = options.waitForTimelineMs ?? 0;
  for (let waited = 0; ; waited += 500) {
    const raw = await fsp.readFile(timelineFile, 'utf8').catch(() => null);
    if (raw) {
      const timeline = JSON.parse(raw) as Timeline;
      timeline.tracks = [
        ...timeline.tracks.filter((track) => track.id !== 'cohost-voice'),
        { id: 'cohost-voice', kind: 'audio', file: 'tracks/cohost-voice.wav', offsetSec: 0, durationSec: cohostVoiceSec, sampleRate: LIVE_SAMPLE_RATE },
      ];
      timeline.events = 'events/session.jsonl';
      await fsp.writeFile(timelineFile, JSON.stringify(timeline, null, 2));
      onTimeline = true;
      if (options.preview ?? true) preview = await writePreview(dir, timeline);
      break;
    }
    if (waited >= wait) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return { projectDir: dir, cohostVoiceSec, eventCount: sorted.length, onTimeline, preview, lanes: composed, skipped };
}

/** Replay a lane's segment journal into its replies, and find out how much of each chunk can be read. */
async function loadLane(dir: string, manifest: LaneManifest, verify: boolean): Promise<LoadedLane> {
  const available = new Map<number, number>();
  const damaged: number[] = [];
  for (const chunk of manifest.chunks) {
    const size = (await fsp.stat(path.join(dir, chunk.file)).catch(() => null))?.size ?? 0;
    const bytes = Math.min(chunk.bytes, size - (size % 2));
    available.set(chunk.index, bytes);
    if (chunk.damaged || bytes < chunk.bytes || (verify && chunk.sha256 && (await hashFile(path.join(dir, chunk.file), chunk.bytes)) !== chunk.sha256)) damaged.push(chunk.index);
  }
  // The same rules the old in-memory recording followed, applied to the journal in the order it was written.
  const replies = new Map<number, ReplyState>();
  const reply = (id: number) => {
    let state = replies.get(id);
    if (!state) replies.set(id, (state = { pieces: [], bytes: 0, text: '', spans: [], timed: false, done: false, heldSamples: [], playedAgain: 0 }));
    return state;
  };
  await readJournal<SegmentFact>(path.join(dir, manifest.files.segments), (fact) => {
    if (fact.kind === 'audio') {
      const state = reply(fact.reply);
      state.pieces.push({ chunk: fact.chunk, offset: fact.offset, bytes: fact.bytes });
      state.bytes += fact.bytes;
    } else if (fact.kind === 'text') {
      const state = reply(fact.reply);
      state.text += fact.text;
      if (fact.timed) state.timed = true;
      const last = state.spans.at(-1);
      if (last && last.atByte === fact.atByte) last.text += fact.text;
      else state.spans.push({ text: fact.text, atByte: fact.atByte });
    }
    else if (fact.kind === 'played') {
      const state = reply(fact.reply);
      if (fact.again) {
        state.playedAt = fact.playedAt;
        state.playedAgain += 1;
      } else state.playedAt ??= fact.playedAt;
    } else if (fact.kind === 'held') replies.get(fact.reply)?.heldSamples.push(fact.sample);
    else if (fact.kind === 'cut') {
      const state = replies.get(fact.reply);
      if (state && state.cutMs === undefined) state.cutMs = fact.heardMs;
    } else if (fact.kind === 'done') reply(fact.reply).done = true;
  });
  return { dir, manifest, available, damaged, replies, missingBytes: 0 };
}

/**
 * Write the WAV a window at a time: the header (its length is known from the placements), then each
 * window of silence with every placed voice that overlaps it added in, clipped after each addition.
 */
async function mixTrack(file: string, placements: Placement[], dataBytes: number, windowSeconds: number): Promise<void> {
  const windowSamples = Math.max(1, Math.round(windowSeconds * LIVE_SAMPLE_RATE));
  const mix = new Int16Array(windowSamples);
  const mixBytes = Buffer.from(mix.buffer, mix.byteOffset, mix.byteLength);
  const voice = new Int16Array(windowSamples);
  const voiceBytes = Buffer.from(voice.buffer, voice.byteOffset, voice.byteLength);
  const byStart = [...placements].sort((a, b) => a.startByte - b.startByte || a.order - b.order);
  const handles = new ChunkFiles();
  const tmp = `${file}.part`;
  const out = await fsp.open(tmp, 'w');
  try {
    await out.write(wavHeader(dataBytes), 0, 44, 0);
    let next = 0;
    let active: Placement[] = [];
    for (let from = 0; from < dataBytes; from += windowSamples * 2) {
      const to = Math.min(dataBytes, from + windowSamples * 2);
      mix.fill(0, 0, (to - from) / 2);
      while (next < byStart.length && byStart[next]!.startByte < to) active.push(byStart[next++]!);
      active = active.filter((p) => p.startByte + p.length > from);
      active.sort((a, b) => a.order - b.order);
      for (const p of active) {
        const a = Math.max(from, p.startByte);
        const b = Math.min(to, p.startByte + p.length);
        if (b <= a) continue;
        await readReply(p, a - p.startByte, b - p.startByte, voiceBytes, handles);
        const at = (a - from) / 2;
        const n = (b - a) / 2;
        for (let i = 0; i < n; i++) {
          const sum = mix[at + i]! + voice[i]!;
          mix[at + i] = sum > 32767 ? 32767 : sum < -32768 ? -32768 : sum;
        }
      }
      await out.write(mixBytes, 0, to - from, 44 + from);
    }
    await out.sync();
  } finally {
    await out.close();
    await handles.close();
  }
  await renameRetrying(tmp, file);
}

/** Bytes [from, to) of a placed reply's audio into `into`, from its chunks; what is not on disk is silence. */
async function readReply(p: Placement, from: number, to: number, into: Buffer, files: ChunkFiles): Promise<void> {
  const pieces = p.state.pieces;
  let { index, base } = p.cursor;
  while (index < pieces.length && base + pieces[index]!.bytes <= from) base += pieces[index++]!.bytes;
  let pos = from;
  let dst = 0;
  while (pos < to && index < pieces.length) {
    const piece = pieces[index]!;
    const inPiece = pos - base;
    const take = Math.min(piece.bytes - inPiece, to - pos);
    let got = 0;
    if (piece.chunk !== null) {
      const start = piece.offset + inPiece;
      const readable = Math.max(0, Math.min(take, (p.lane.available.get(piece.chunk) ?? 0) - start));
      if (readable > 0) got = await files.read(path.join(p.lane.dir, chunkFile(piece.chunk)), into, dst, readable, start);
    }
    if (got < take) {
      into.fill(0, dst + got, dst + take);
      p.lane.missingBytes += take - got;
    }
    pos += take;
    dst += take;
    if (inPiece + take === piece.bytes) base += pieces[index++]!.bytes;
  }
  if (dst < to - from) into.fill(0, dst, to - from);
  p.cursor = { index, base };
}

/** A few chunk files kept open while mixing (a reply rarely spans more than two). */
class ChunkFiles {
  private open = new Map<string, FileHandle>();

  async read(file: string, into: Buffer, at: number, bytes: number, position: number): Promise<number> {
    let handle = this.open.get(file);
    if (!handle) {
      handle = await fsp.open(file, 'r');
      this.open.set(file, handle);
      if (this.open.size > 8) {
        const [oldest, old] = this.open.entries().next().value!;
        this.open.delete(oldest);
        await old.close();
      }
    }
    let got = 0;
    while (got < bytes) {
      const { bytesRead } = await handle.read(into, at + got, bytes - got, position + got);
      if (bytesRead === 0) break;
      got += bytesRead;
    }
    return got;
  }

  async close(): Promise<void> {
    for (const handle of this.open.values()) await handle.close().catch(() => undefined);
    this.open.clear();
  }
}

function wavHeader(dataBytes: number): Buffer {
  const wav = Buffer.alloc(44);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(LIVE_SAMPLE_RATE, 24);
  wav.writeUInt32LE(BYTES_PER_SECOND, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataBytes, 40);
  return wav;
}

/** Lines to a file, a batch at a time, then into place in one rename. */
async function writeLines(file: string, lines: string[]): Promise<void> {
  const tmp = `${file}.part`;
  const out = fs.createWriteStream(tmp);
  const done = new Promise<void>((resolve, reject) => {
    out.on('finish', resolve);
    out.on('error', reject);
  });
  for (let i = 0; i < lines.length; i += 1000) {
    if (!out.write(lines.slice(i, i + 1000).join('\n') + '\n')) await new Promise<void>((resolve) => out.once('drain', () => resolve()));
  }
  if (lines.length === 0) out.write('\n');
  out.end();
  await done;
  await renameRetrying(tmp, file);
}
