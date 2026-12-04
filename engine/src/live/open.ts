import fsp from 'node:fs/promises';
import path from 'node:path';
import { projectsDir } from '../config.js';
import { readDisk } from './disk.js';
import { writeJsonAtomic } from './lane.js';

/**
 * The studio's resource lease: whether real-time work (a live session, a camera and mic capture) is
 * going on, so that heavy work (cutting a session, rendering, transcribing on the graphics card the
 * producer's ears also use) waits for it to end.
 *
 * It used to be a count in memory with a one-hour escape: a render queued during a show longer than an
 * hour started on the graphics card in the middle of it, and after an engine restart the count read
 * zero while the studio might still be capturing. Now:
 *
 * - Whatever holds the studio (holdStudio) holds it until it lets go. No timer lets go for it, and
 *   heavy work never stops waiting because it has waited long (studioFree has no time limit).
 * - The lease is kept on disk, `projects/_leases/studio.json`: who holds it (pid, session id, kind),
 *   when it was taken and last renewed, and how long a renewal is good for. It is renewed every third
 *   of that while held, and marked released when the last holder lets go.
 * - A lease that stopped being renewed (its process died) is not simply taken for free. Before it is
 *   reclaimed the actual state is checked: is the owner's process still running, and is anything still
 *   being recorded (this process's capture and live sockets, and the files the owner was writing). What
 *   was decided, and why, is written down in `projects/_leases/decisions.jsonl` and the engine's log.
 * - While the disk is below its hard limit (see disk.ts), heavy work waits as well.
 */

export type LeaseKind = 'live' | 'capture';

export interface LeaseHolder {
  sessionId: string;
  kind: LeaseKind;
  /** ISO time. */
  since: string;
}

/** What `projects/_leases/studio.json` holds. */
export interface StudioLease {
  v: 1;
  owner: { pid: number; sessionId: string; kind: LeaseKind };
  /** Everything in the owner's process holding the studio when it was last written (the owner first). */
  holders: LeaseHolder[];
  startedAt: string;
  renewedAt: string;
  /** A renewal is good for this long; one older than this is stale, and is checked before it is reclaimed. */
  ttlMs: number;
  /** Set when the last holder let go, or when a stale lease was reclaimed. */
  releasedAt: string | null;
  releasedBy?: 'holder' | 'recovery' | 'creator';
  /** Why it was reclaimed, when it was. */
  why?: string;
}

/** One check of the actual state: a reason the studio is still busy, or null. */
export type StudioProbe = (lease: StudioLease | null) => Promise<string | null> | string | null;

/**
 * How many live sessions are open right now, kept for anything that reads it. It lives here, apart from
 * the session code, so the work that should wait for a session to end can ask without depending on the
 * session code itself.
 */
export const liveSessions = { open: 0, closedAt: 0 };

const DEFAULT_TTL_MS = 30_000;

interface LeaseConfig {
  /** Where the lease is kept; null for the projects folder's `_leases`, looked up when it is needed. */
  dir: string | null;
  ttlMs: number;
  now: () => number;
  /** Is a process with this id running? */
  pidAlive: (pid: number) => boolean;
  /** How often a waiting studioFree looks again. */
  pollMs: number;
  /** Write the decisions to the engine's log as well. */
  quiet: boolean;
}

function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists, it is just not ours to signal.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const config: LeaseConfig = { dir: null, ttlMs: DEFAULT_TTL_MS, now: () => Date.now(), pidAlive: processAlive, pollMs: 5000, quiet: false };

const holders = new Map<number, { sessionId: string; kind: LeaseKind; since: number }>();
let nextHolder = 0;
let leaseStartedAt = 0;
/** When this process's last holder let go (0 for never). */
let releasedHereAt = 0;
let renewTimer: NodeJS.Timeout | null = null;
let writing: Promise<void> = Promise.resolve();
const probes = new Map<string, StudioProbe>();
let lastDecision = '';
/** Who the lease was last written for: it says so still once released. */
let lastOwner: StudioLease['owner'] | null = null;

// (Looked up each time rather than when this file is loaded: a test that points YAPPED_PROJECTS at a
// temporary folder after something has loaded the config must not have its leases land in the real one.)
const leaseDir = () => config.dir ?? path.join(process.env.YAPPED_PROJECTS ?? projectsDir, '_leases');
const leaseFile = () => path.join(leaseDir(), 'studio.json');
/** The projects folder the lease belongs to. */
const projectsRoot = () => path.dirname(leaseDir());
const iso = (ms: number) => new Date(ms).toISOString();

/** Point the lease somewhere else, or give it another clock or process check (tests). */
export function configureStudioLease(options: Partial<LeaseConfig>): void {
  Object.assign(config, options);
}

/**
 * Add a check of the actual state that crash recovery makes before reclaiming a stale lease: OBS's
 * recording or a capture device, say. A probe returns why the studio is still busy, or null.
 */
export function watchStudioState(name: string, probe: StudioProbe): () => void {
  probes.set(name, probe);
  return () => void probes.delete(name);
}

function snapshot(): StudioLease | null {
  const now = config.now();
  const list = [...holders.values()];
  const first = list[0];
  if (!first) return null;
  lastOwner = { pid: process.pid, sessionId: first.sessionId, kind: first.kind };
  return {
    v: 1,
    owner: lastOwner,
    holders: list.map((holder) => ({ sessionId: holder.sessionId, kind: holder.kind, since: iso(holder.since) })),
    startedAt: iso(leaseStartedAt),
    renewedAt: iso(now),
    ttlMs: config.ttlMs,
    releasedAt: null,
  };
}

/** Write the lease as it stands now (one write at a time; each replaces the file whole). */
function writeLease(released?: StudioLease): Promise<void> {
  const next = writing
    .then(async () => {
      const lease = released ?? snapshot();
      if (!lease) return;
      await fsp.mkdir(leaseDir(), { recursive: true });
      await writeJsonAtomic(leaseFile(), lease);
    })
    .catch((err) => console.error(`[studio] could not write the lease: ${err instanceof Error ? err.message : err}`));
  writing = next;
  return next;
}

/** Renew the lease now (the renewal timer does this every third of its ttl while anything holds it). */
export function renewStudioLease(): Promise<void> {
  return holders.size ? writeLease() : writing;
}

/** Wait for the lease's writes to reach the disk. */
export function leaseWritten(): Promise<void> {
  return writing;
}

/**
 * Hold the studio for a live session or a capture. Returns the function that lets go; calling it more
 * than once does nothing. Until then heavy work waits, however long that is.
 */
export function holdStudio(sessionId: string, kind: LeaseKind): () => void {
  const id = ++nextHolder;
  const now = config.now();
  if (holders.size === 0) leaseStartedAt = now;
  holders.set(id, { sessionId, kind, since: now });
  if (kind === 'live') liveSessions.open += 1;
  if (!renewTimer) {
    renewTimer = setInterval(() => void renewStudioLease(), Math.max(1000, Math.floor(config.ttlMs / 3)));
    renewTimer.unref();
  }
  void writeLease();
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    holders.delete(id);
    const at = config.now();
    if (kind === 'live') {
      liveSessions.open -= 1;
      liveSessions.closedAt = at;
    }
    if (holders.size > 0) return void writeLease();
    releasedHereAt = at;
    if (renewTimer) clearInterval(renewTimer);
    renewTimer = null;
    void writeLease({ v: 1, owner: lastOwner ?? { pid: process.pid, sessionId, kind }, holders: [], startedAt: iso(leaseStartedAt), renewedAt: iso(at), ttlMs: config.ttlMs, releasedAt: iso(at), releasedBy: 'holder' });
  };
}

/** What holds the studio in this process now. */
export function studioHolders(): LeaseHolder[] {
  return [...holders.values()].map((holder) => ({ sessionId: holder.sessionId, kind: holder.kind, since: iso(holder.since) }));
}

export async function readStudioLease(): Promise<StudioLease | null> {
  try {
    const lease = JSON.parse(await fsp.readFile(leaseFile(), 'utf8')) as StudioLease;
    return lease?.v === 1 && lease.owner ? lease : null;
  } catch {
    return null;
  }
}

function decide(decision: Record<string, unknown> & { what: string }): void {
  const key = JSON.stringify(decision);
  if (key === lastDecision) return;
  lastDecision = key;
  const line = { at: iso(config.now()), pid: process.pid, ...decision };
  if (!config.quiet) console.log(`[studio] ${decision.what}`);
  void fsp
    .mkdir(leaseDir(), { recursive: true })
    .then(() => fsp.appendFile(path.join(leaseDir(), 'decisions.jsonl'), JSON.stringify(line) + '\n'))
    .catch(() => undefined);
}

/**
 * The files a stale lease's owner was writing, if any changed within its ttl: the capture's tracks, or
 * the live connection's log (a live session is held under its connection id, which is its log's name).
 */
async function ownerStillWriting(lease: StudioLease): Promise<string | null> {
  const now = config.now();
  const fresh = async (file: string) => ((await fsp.stat(file).catch(() => null))?.mtimeMs ?? 0) > now - lease.ttlMs;
  for (const holder of lease.holders.length ? lease.holders : [{ sessionId: lease.owner.sessionId, kind: lease.owner.kind, since: lease.startedAt }]) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(holder.sessionId)) continue;
    if (holder.kind === 'live') {
      if (await fresh(path.join(projectsRoot(), '_live-logs', `${holder.sessionId}.jsonl`))) return `the live log of ${holder.sessionId} is still being written`;
    } else {
      const tracks = path.join(projectsRoot(), holder.sessionId, 'tracks');
      const names = await fsp.readdir(tracks).catch(() => [] as string[]);
      for (const name of names) if (await fresh(path.join(tracks, name))) return `${holder.sessionId}'s ${name} is still being written`;
    }
  }
  return null;
}

export interface StudioVerdict {
  free: boolean;
  why: string;
}

/**
 * Whether heavy work may start now. Busy while anything here holds the studio, within `quietMs` of the
 * last release, while another live process holds an unreleased lease, and while the disk is below its
 * hard limit. A stale lease whose owner has gone is reclaimed only once nothing is found still recording.
 */
export async function studioVerdict(quietMs = 0): Promise<StudioVerdict> {
  const now = config.now();
  if (holders.size) {
    const list = studioHolders()
      .map((holder) => `${holder.kind} ${holder.sessionId}`)
      .join(', ');
    return { free: false, why: `the studio is in use here (${list})` };
  }
  if (now - releasedHereAt < quietMs) return { free: false, why: `the studio was in use ${Math.round((now - releasedHereAt) / 1000)} s ago` };

  // (A release or renewal of ours still on its way to the disk is not mistaken for a stale lease.)
  await writing;
  const lease = await readStudioLease();
  if (lease && lease.releasedAt) {
    // Reclaimed by recovery: it was last known to be in use when it was last renewed.
    const since = now - Date.parse(lease.releasedBy === 'recovery' ? lease.renewedAt : lease.releasedAt);
    if (since < quietMs) return { free: false, why: `the studio was in use ${Math.round(since / 1000)} s ago` };
  } else if (lease) {
    const age = now - Date.parse(lease.renewedAt);
    const whose = `${lease.owner.kind} ${lease.owner.sessionId} (pid ${lease.owner.pid})`;
    const ours = lease.owner.pid === process.pid;
    if (!ours && age <= lease.ttlMs) return { free: false, why: `the studio is in use by ${whose}, renewed ${Math.round(age / 1000)} s ago` };
    // Ours with nothing holding it here is a release that never reached the disk (or an earlier engine
    // that had this process id). Anyone else's has stopped being renewed: check before reclaiming it.
    if (!ours && config.pidAlive(lease.owner.pid)) {
      decide({ what: `waiting: the lease of ${whose} was last renewed ${Math.round(age / 1000)} s ago, but that process is still running, so it is not taken for gone`, decision: 'wait', owner: lease.owner });
      return { free: false, why: `${whose} stopped renewing the lease but is still running` };
    }
    const checks = [() => ownerStillWriting(lease), ...probes.values()].map((probe) => () => Promise.resolve(probe(lease)).catch((err: unknown) => `a check failed (${err instanceof Error ? err.message : err})`));
    for (const check of checks) {
      const busy = await check();
      if (busy) {
        decide({ what: `waiting: the lease of ${whose} is stale and its process has gone, but ${busy}`, decision: 'wait', owner: lease.owner, busy });
        return { free: false, why: busy };
      }
    }
    if (holders.size) return { free: false, why: 'the studio was taken while its lease was checked' };
    const why = ours ? `held by this process with nothing holding it` : `its process (pid ${lease.owner.pid}) is not running and nothing is still recording`;
    decide({ what: `reclaimed the lease of ${whose}: ${why}`, decision: 'reclaim', owner: lease.owner, renewedAt: lease.renewedAt });
    await writeLease({ ...lease, releasedAt: iso(now), releasedBy: 'recovery', why });
    if (age < quietMs) return { free: false, why: `the studio was in use ${Math.round(age / 1000)} s ago (reclaimed from ${whose})` };
  }

  const disk = await readDisk(projectsRoot(), now);
  if (disk.level === 'critical') {
    decide({ what: `heavy work waits: ${disk.detail}`, decision: 'disk', minutesLeft: Math.round(disk.minutesLeft) });
    return { free: false, why: disk.detail };
  }
  lastDecision = '';
  return { free: true, why: 'nothing is recording' };
}

/**
 * Resolves once heavy work may start: nothing holds the studio, none has for `quietMs` (a creator who
 * has just finished one game often starts the next within the minute, and the cut of the first then
 * landed its transcription on the second one's opening), and the disk has room. It never gives up
 * waiting: a render that waited an hour is still not allowed to start under a recording.
 */
export async function studioFree(quietMs = 0, onWait?: () => void): Promise<void> {
  let told = false;
  let said = '';
  for (;;) {
    const verdict = await studioVerdict(quietMs);
    if (verdict.free) return;
    if (!told) onWait?.();
    told = true;
    if (verdict.why !== said && !config.quiet) console.log(`[studio] heavy work waits: ${verdict.why}`);
    said = verdict.why;
    await new Promise((resolve) => setTimeout(resolve, config.pollMs));
  }
}

/** For tests: forget everything held in this process. */
export function resetStudioLease(): void {
  holders.clear();
  liveSessions.open = 0;
  liveSessions.closedAt = 0;
  releasedHereAt = 0;
  lastDecision = '';
  lastOwner = null;
  if (renewTimer) clearInterval(renewTimer);
  renewTimer = null;
}

