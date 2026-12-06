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
/**
 * A lease not renewed for this many ttls is not taken as held just because its process id is in use.
 * A running engine renews every third of a ttl, so one silent this long is not holding anything; and
 * Windows hands a dead engine's process id to the next process soon enough (the engine itself starts
 * many short ffmpeg and node children), so a live id alone proved nothing and kept heavy work waiting
 * for ever. Past this the actual state is still checked (the owner's files, any probe) before it is
 * reclaimed.
 */
export const ABANDONED_AFTER_TTLS = 3;
/** The same wait is written down again after this long, so the log says it is still waiting without filling up. */
const DECISION_REPEAT_MS = 10 * 60_000;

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
let lastDecisionAt = 0;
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
 *
 * Nothing registers one yet: OBS control is not part of this module's branch, so for now crash recovery
 * checks the capture tracks and live logs under projects/ only. OBS records and streams outside that
 * folder and keeps going when the engine dies, so its control module should register a probe that says
 * busy while OBS is recording or streaming, and busy when OBS cannot be reached (unknown is not free).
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

/**
 * Write a decision down, once per change of mind. `what` and any field in `vary` (how much disk is
 * left) change from one look to the next and are not what makes it a new decision: a wait polled every
 * few seconds would otherwise write a line each time, thousands a day. The same wait is written again
 * every ten minutes, so a long one still shows in the log.
 */
function decide(decision: Record<string, unknown> & { what: string }, vary: string[] = []): void {
  const { what: _what, ...same } = decision;
  for (const name of vary) delete same[name];
  const key = JSON.stringify(same);
  const now = config.now();
  if (key === lastDecision && now - lastDecisionAt < DECISION_REPEAT_MS) return;
  lastDecision = key;
  lastDecisionAt = now;
  const line = { at: iso(config.now()), pid: process.pid, ...decision };
  if (!config.quiet) console.log(`[studio] ${decision.what}`);
  // One after another, so the lines are in the order they were decided (two appends in flight need not be).
  const dir = leaseDir();
  decisionsWriting = decisionsWriting
    .then(() => fsp.mkdir(dir, { recursive: true }))
    .then(() => fsp.appendFile(path.join(dir, 'decisions.jsonl'), JSON.stringify(line) + '\n'))
    .catch(() => undefined);
}

let decisionsWriting: Promise<void> = Promise.resolve();

/** Settles once every decision written down so far is in decisions.jsonl. */
export function decisionsWritten(): Promise<void> {
  return decisionsWriting;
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
    // A process with the owner's id still running is given a few ttls to renew (a busy engine can be
    // late); past that the id is taken as proof of nothing, and the files and probes decide.
    const pidRunning = !ours && config.pidAlive(lease.owner.pid);
    if (pidRunning && age <= lease.ttlMs * ABANDONED_AFTER_TTLS) {
      decide({ what: `waiting: the lease of ${whose} was last renewed ${Math.round(age / 1000)} s ago, but that process is still running, so it is not taken for gone yet`, decision: 'wait', owner: lease.owner });
      return { free: false, why: `${whose} stopped renewing the lease but is still running` };
    }
    const checks = [() => ownerStillWriting(lease), ...probes.values()].map((probe) => () => Promise.resolve(probe(lease)).catch((err: unknown) => `a check failed (${err instanceof Error ? err.message : err})`));
    for (const check of checks) {
      const busy = await check();
      if (busy) {
        decide({ what: `waiting: the lease of ${whose} is stale${pidRunning ? '' : ' and its process has gone'}, but ${busy}`, decision: 'wait', owner: lease.owner, busy });
        return { free: false, why: busy };
      }
    }
    if (holders.size) return { free: false, why: 'the studio was taken while its lease was checked' };
    const why = ours
      ? `held by this process with nothing holding it`
      : pidRunning
        ? `not renewed for ${Math.round(age / 1000)} s (process id ${lease.owner.pid} is in use, but no engine holding a lease stays silent that long) and nothing is still recording`
        : `its process (pid ${lease.owner.pid}) is not running and nothing is still recording`;
    decide({ what: `reclaimed the lease of ${whose}: ${why}`, decision: 'reclaim', owner: lease.owner, renewedAt: lease.renewedAt });
    await writeLease({ ...lease, releasedAt: iso(now), releasedBy: 'recovery', why });
    if (age < quietMs) return { free: false, why: `the studio was in use ${Math.round(age / 1000)} s ago (reclaimed from ${whose})` };
  }

  const disk = await readDisk(projectsRoot(), now);
  if (disk.level === 'critical') {
    decide({ what: `heavy work waits: ${disk.detail}`, decision: 'disk', minutesLeft: Math.round(disk.minutesLeft) }, ['minutesLeft']);
    return { free: false, why: disk.detail };
  }
  lastDecision = '';
  lastDecisionAt = 0;
  return { free: true, why: 'nothing is recording' };
}

export interface CreatorRelease {
  released: boolean;
  /** What was done, or why not, in a sentence for the creator. */
  said: string;
  /** What was still found recording when it was asked (the owner's files, any probe). */
  stillActive: string[];
}

/**
 * Let go of a lease the creator says is stuck (an engine that died and left it, with something the
 * checks cannot see past). No timer ever lets go of the studio; this is the way out that a person
 * chooses, after being shown what is still being written. It refuses while this process holds the
 * studio, while the lease is still being renewed (an engine is holding it: end the session there, as
 * its next renewal would take it back anyway), and while anything is still found recording, unless
 * `force` is given for the last two.
 */
export async function releaseStudioByCreator(options: { force?: boolean } = {}): Promise<CreatorRelease> {
  const now = config.now();
  if (holders.size) {
    const list = studioHolders()
      .map((holder) => `${holder.kind} ${holder.sessionId}`)
      .join(', ');
    return { released: false, said: `The studio is held by this engine (${list}): end that session or capture instead.`, stillActive: [] };
  }
  await writing;
  const lease = await readStudioLease();
  if (!lease || lease.releasedAt) return { released: false, said: 'The studio is not held: nothing to let go.', stillActive: [] };
  const whose = `${lease.owner.kind} ${lease.owner.sessionId} (pid ${lease.owner.pid})`;
  const age = now - Date.parse(lease.renewedAt);
  const checks = [() => ownerStillWriting(lease), ...probes.values()].map((probe) => () => Promise.resolve(probe(lease)).catch((err: unknown) => `a check failed (${err instanceof Error ? err.message : err})`));
  const stillActive: string[] = [];
  for (const check of checks) {
    const busy = await check();
    if (busy) stillActive.push(busy);
  }
  if (!options.force) {
    if (age <= lease.ttlMs) return { released: false, said: `The lease of ${whose} was renewed ${Math.round(age / 1000)} s ago: an engine is holding it. End the session there (or pass --force).`, stillActive };
    if (stillActive.length) return { released: false, said: `Not let go: ${stillActive.join('; ')}. Pass --force to let go anyway.`, stillActive };
  }
  const why = `let go by the creator${options.force ? ' (forced)' : ''}, ${Math.round(age / 1000)} s after its last renewal${stillActive.length ? `, while ${stillActive.join('; ')}` : ''}`;
  decide({ what: `released the lease of ${whose}: ${why}`, decision: 'creator-release', owner: lease.owner, renewedAt: lease.renewedAt, stillActive });
  await writeLease({ ...lease, releasedAt: iso(now), releasedBy: 'creator', why });
  return { released: true, said: `Let go of the lease of ${whose}. Renders and transcription can start.`, stillActive };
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
  lastDecisionAt = 0;
  lastOwner = null;
  if (renewTimer) clearInterval(renewTimer);
  renewTimer = null;
}

