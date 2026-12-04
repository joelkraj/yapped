import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

/**
 * What can be got back from a session whose engine stopped before it finished saving.
 *
 * Sessions recorded before the lanes (lane.ts) kept the cohost's voice and the events in memory until
 * the end, and the mic file's header was written last, so a crash left a mic file whose header is all
 * zeroes, no sidecar, and nothing of the cohost but the text log in `_live-logs`. The recovery script
 * used to read the rate from that zeroed header and fail. Here:
 *
 * - The mic's rate comes from its sidecar, else a header that says one, else the rate that makes the
 *   file as long as the session is known to have run (from its live log, or when the file was last
 *   written). A rate that fits none of them closely is not guessed: recovery stops and says so.
 * - The events come back from the live log: everything the session would have kept (see `keep` in
 *   socket.ts), placed on the session clock by the camera's start time the studio sent it.
 * - What cannot come back is said plainly: the cohost's voice of such a session was never on disk.
 */

/** Rates the studio's mic has been opened at, most likely first. */
export const MIC_RATES = [48000, 44100, 32000, 24000, 22050, 16000];
/** How far the evidence and the file's length may disagree, as a share, for a rate to be taken from it. */
const RATE_FIT = 0.1;

export interface RateEvidence {
  /** How long the session ran, in seconds, by this account. */
  seconds: number;
  from: string;
}

export interface MicRate {
  rate: number;
  from: 'sidecar' | 'header' | 'evidence' | 'given';
  note: string;
}

/** The rate a mic header says, or 0 when it says none (a header never written is all zeroes). */
export function headerRate(header: Buffer): number {
  if (header.length < 44 || header.toString('latin1', 0, 4) !== 'RIFF' || header.toString('latin1', 8, 12) !== 'WAVE') return 0;
  const rate = header.readUInt32LE(24);
  return rate >= 8000 && rate <= 192000 ? rate : 0;
}

/** Work out the mic's rate, or throw saying why it cannot be. */
export function micRate(input: { dataBytes: number; channels?: number; sidecarRate?: number | null; headerRate?: number; given?: number; evidence: RateEvidence[] }): MicRate {
  const valid = (rate: number | null | undefined): rate is number => !!rate && rate >= 8000 && rate <= 192000;
  if (valid(input.given)) return { rate: input.given, from: 'given', note: `${input.given} Hz, as given.` };
  if (valid(input.sidecarRate)) return { rate: input.sidecarRate, from: 'sidecar', note: `${input.sidecarRate} Hz, from the mic's sidecar.` };
  if (valid(input.headerRate)) return { rate: input.headerRate, from: 'header', note: `${input.headerRate} Hz, from the mic file's header.` };
  const frameBytes = 2 * (input.channels ?? 1);
  const evidence = input.evidence.find((one) => Number.isFinite(one.seconds) && one.seconds > 1);
  if (!evidence) throw new Error('The mic file has no rate in its header and no sidecar, and nothing says how long the session ran. Give the rate with --rate.');
  const fits = MIC_RATES.map((rate) => {
    const seconds = input.dataBytes / frameBytes / rate;
    return { rate, seconds, off: Math.abs(seconds - evidence.seconds) / evidence.seconds };
  }).sort((a, b) => a.off - b.off);
  const best = fits[0]!;
  if (best.off > RATE_FIT) {
    throw new Error(`The mic file has no rate in its header and no sidecar, and no usual rate makes it as long as the session ran (${evidence.seconds.toFixed(1)} s by ${evidence.from}; the nearest is ${best.rate} Hz at ${best.seconds.toFixed(1)} s). Give the rate with --rate.`);
  }
  return { rate: best.rate, from: 'evidence', note: `${best.rate} Hz: the mic file's header was never written and it has no sidecar; at that rate it runs ${best.seconds.toFixed(1)} s, and the session ran ${evidence.seconds.toFixed(1)} s by ${evidence.from}.` };
}

/** When a live log's connection began, from its name (`2026-11-25T03-00-54-805Z.jsonl`). */
export function logStartMs(logName: string): number | null {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/.exec(path.basename(logName));
  if (!match) return null;
  const ms = Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`);
  return Number.isFinite(ms) ? ms : null;
}

/** The live logs of the connections that recorded into this session, oldest first. */
export async function findLiveLogs(projectsRoot: string, sessionId: string): Promise<string[]> {
  const dir = path.join(projectsRoot, '_live-logs');
  const names = (await fsp.readdir(dir).catch(() => [] as string[])).filter((name) => name.endsWith('.jsonl')).sort();
  const found: string[] = [];
  const needle = `"sessionId":"${sessionId}"`;
  for (const name of names) {
    const text = await fsp.readFile(path.join(dir, name), 'utf8').catch(() => '');
    if (text.includes(needle) && text.includes('"type":"recording"')) found.push(path.join(dir, name));
  }
  return found;
}

/** What the session kept for its recording (socket.ts `keep`, and the creator's and chat's notes), by the log's `type`. */
const KEPT = new Set(['game', 'laugh', 'murmur', 'reader', 'referee', 'sound', 'producer', 'you-start', 'you-stop', 'you-text', 'memory', 'memory-opening', 'cohost-said']);

export interface LogEvents {
  /** When the camera began, on which the session clock starts. */
  startEpochMs: number;
  /** When the connection began (its log's `t` counts from here). */
  connectionStartMs: number;
  /** The recovered event lines, `{ t, ...entry }` on the session clock, in order. */
  lines: Record<string, unknown>[];
  /** The last moment the log accounts for, on the session clock. */
  lastSec: number;
  /** The cohost's replies the studio played, and how many of those the creator talked over. */
  played: number;
  interrupted: number;
  /** The first and last of them, on the session clock. */
  playedFromSec: number | null;
  playedToSec: number | null;
  /** Unreadable lines (a half-written last one), left out. */
  tornBytes: number;
}

/**
 * The events of a session, rebuilt from one connection's live log. Each line is what the recording
 * would have kept at the time the log has it (to a tenth of a second), on the session clock. The
 * cohost's words come back as `cohost-said` lines; its voice does not come back at all.
 */
export function eventsFromLiveLog(text: string, logName: string, sessionId: string): LogEvents {
  const connectionStartMs = logStartMs(logName);
  if (connectionStartMs === null) throw new Error(`${path.basename(logName)} is not named as a live log is (its connection's start time).`);
  const raw = text.split('\n');
  let tornBytes = 0;
  const entries: Record<string, unknown>[] = [];
  raw.forEach((line, index) => {
    if (!line.trim()) return;
    try {
      entries.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
      // Only the last line can be half-written by a crash; anything else unreadable is left out the same way.
      tornBytes += Buffer.byteLength(line) + (index < raw.length - 1 ? 1 : 0);
    }
  });
  const started = entries.find((entry) => entry.type === 'recording' && entry.sessionId === sessionId && typeof entry.startedAtEpochMs === 'number');
  if (!started) throw new Error(`${path.basename(logName)} never says it was recording into ${sessionId}.`);
  const startEpochMs = started.startedAtEpochMs as number;
  const offsetSec = (connectionStartMs - startEpochMs) / 1000;
  const round = (sec: number) => Math.round(sec * 1000) / 1000;
  const lines: Record<string, unknown>[] = [];
  const played = new Map<number, number>();
  let interrupted = 0;
  let lastSec = 0;
  for (const entry of entries) {
    const { t, ...rest } = entry;
    if (typeof t !== 'number') continue;
    const at = round(t + offsetSec);
    lastSec = Math.max(lastSec, at);
    if (rest.from === 'creator') {
      if (rest.type === 'played' && typeof rest.reply === 'number' && !played.has(rest.reply)) played.set(rest.reply, typeof rest.atEpochMs === 'number' ? round((rest.atEpochMs - startEpochMs) / 1000) : at);
      if (rest.type === 'interrupted') interrupted += 1;
      if (rest.type === 'text' || rest.type === 'game') lines.push({ t: at, ...rest });
      continue;
    }
    if (rest.type === 'chat') {
      const { type: _type, ...said } = rest;
      lines.push({ t: at, from: 'chat', ...said });
    } else if (typeof rest.type === 'string' && KEPT.has(rest.type)) lines.push({ t: at, ...rest });
  }
  const times = [...played.values()].filter((sec) => sec >= 0);
  return {
    startEpochMs,
    connectionStartMs,
    lines: lines.filter((line) => (line.t as number) >= 0).sort((a, b) => (a.t as number) - (b.t as number)),
    lastSec,
    played: played.size,
    interrupted,
    playedFromSec: times.length ? Math.min(...times) : null,
    playedToSec: times.length ? Math.max(...times) : null,
    tornBytes,
  };
}

/** The mic file's rate and length, worked out as recovery needs them. */
export async function readMic(tracksDir: string, evidence: RateEvidence[], given?: number) {
  const micFile = path.join(tracksDir, 'creator-mic.wav');
  const sidecar = await fsp.readFile(path.join(tracksDir, 'creator-mic.json'), 'utf8').then(
    (raw) => JSON.parse(raw) as { sampleRate?: number; channels?: number },
    () => null,
  );
  const header = Buffer.alloc(44);
  const handle = await fsp.open(micFile, 'r');
  try {
    await handle.read(header, 0, 44, 0);
  } finally {
    await handle.close();
  }
  const channels = sidecar?.channels || 1;
  const data = Math.max(0, fs.statSync(micFile).size - 44);
  const dataBytes = data - (data % (2 * channels));
  const rate = micRate({ dataBytes, channels, sidecarRate: sidecar?.sampleRate ?? null, headerRate: headerRate(header), given, evidence });
  return { file: micFile, dataBytes, channels, ...rate, seconds: dataBytes / (2 * channels) / rate.rate };
}

/** How recently a file under tracks/ or lanes/ may have changed for its session still to count as being recorded. */
export const STILL_WRITING_MS = 30_000;

/**
 * Why a session must not be recovered now, or null. Recovery finishes the session (which rewrites the
 * raw camera file and removes it) and seals any lane left open, from a process of its own that cannot
 * see the engine's open lanes. Run on a session the engine is still recording or finishing (a wrong id,
 * or one only thought to have crashed), it would remove a file being written and seal a lane still being
 * appended to. So it refuses while the studio's lease names the session or one of its connections and
 * is still renewed, or while any of the session's track or lane files changed in the last 30 s.
 */
export async function stillRecording(projectsRoot: string, sessionId: string, now = Date.now()): Promise<string | null> {
  const dir = path.join(projectsRoot, sessionId);
  const lanes = await fsp.readdir(path.join(dir, 'lanes')).catch(() => [] as string[]);
  const lease = await fsp.readFile(path.join(projectsRoot, '_leases', 'studio.json'), 'utf8').then(
    (raw) => JSON.parse(raw) as { owner?: { pid: number; sessionId: string }; holders?: { sessionId: string; kind: string }[]; renewedAt?: string; ttlMs?: number; releasedAt?: string | null },
    () => null,
  );
  if (lease?.owner && !lease.releasedAt && lease.renewedAt) {
    const age = now - Date.parse(lease.renewedAt);
    // (Three ttls, as the studio itself allows a late renewal before it stops believing a lease.)
    const held = age <= (lease.ttlMs ?? STILL_WRITING_MS) * 3;
    const ours = (lease.holders?.length ? lease.holders : [lease.owner]).find((holder) => holder.sessionId === sessionId || lanes.includes(holder.sessionId));
    if (held && ours) return `the engine (pid ${lease.owner.pid}) holds the studio for ${ours.sessionId === sessionId ? 'this session' : `its connection ${ours.sessionId}`}, renewed ${Math.round(age / 1000)} s ago: it is still being recorded or finished`;
  }
  const files = [
    ...(await fsp.readdir(path.join(dir, 'tracks')).catch(() => [] as string[])).map((name) => path.join(dir, 'tracks', name)),
    ...(
      await Promise.all(
        lanes.map(async (lane) => (await fsp.readdir(path.join(dir, 'lanes', lane)).catch(() => [] as string[])).map((name) => path.join(dir, 'lanes', lane, name))),
      )
    ).flat(),
  ];
  for (const file of files) {
    const changed = (await fsp.stat(file).catch(() => null))?.mtimeMs ?? 0;
    if (now - changed < STILL_WRITING_MS) return `${path.relative(dir, file).split(path.sep).join('/')} changed ${Math.max(0, Math.round((now - changed) / 1000))} s ago: it is still being written`;
  }
  return null;
}
