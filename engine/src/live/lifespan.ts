import type { HealthState } from '@yapped/shared';
import { projectsDir } from '../config.js';
import { env } from '../env.js';
import { watchDisk, type DiskWatch } from './disk.js';
import { holdStudio } from './open.js';
import { spendStatus, spentSentence, trackOpenVoice } from '../budget/budget.js';

/**
 * How long a live connection may run, and what it holds while it does.
 *
 * The voice services bill by the minute or by the token, so a connection that is forgotten, or opened by
 * something that should not have been, must not run on. An ordinary session keeps the limit it always
 * had: 30 minutes (YAPPED_MAX_SESSION_MINUTES), and nothing else. A show (the live socket opened with
 * `show=<id>`) runs for hours, so it gets a production policy instead: a long ceiling (6 hours), an
 * inactivity limit (nobody said anything for 20 minutes), and a cost ceiling worked out with the same
 * prices the usage record uses (usage.ts). The ceiling and the cost count for the show as a whole, across
 * the connections its segments open, not afresh for each one. Each is warned about before it ends the
 * connection, as a health event the creator can see.
 *
 * While the connection is open it also holds the studio (open.ts: renders wait for it) and watches the
 * disk (disk.ts: the creator is told when the room for recording runs low).
 *
 * Every connection, ordinary or show, also counts against the day's and month's live-voice budget
 * (budget/budget.ts): warned at its share (80%), and once it is spent the cohost is retired rather than the
 * connection ended (`retire`: it says a short line and sits out, budget/retire.ts), so the recording and the
 * game carry on. A show's own cost ceiling does the same when `retire` is given. Without `retire` (a caller
 * that cannot keep a session going without its voice) the show ceiling ends the connection as before, and
 * the day's and month's budgets only warn.
 */

export interface SessionPolicy {
  kind: 'ordinary' | 'show';
  showId: string | null;
  /** The ceiling, for the show as a whole when it is one. */
  maxMs: number;
  /** Ended after this long with nothing said by either of them; null for none. */
  idleMs: number | null;
  /** Ended once the voice has cost this much, in dollars, by usage.ts's prices; null for none. */
  maxUsd: number | null;
  /** How long before the ceiling or the idle limit, and at what share of the cost ceiling, the creator is warned. */
  warnBeforeMs: number;
  idleWarnBeforeMs: number;
  warnAtShare: number;
}

const SHOW_ID = /^[A-Za-z0-9_-]{1,80}$/;

function setting(key: string, fallback: number): number {
  const value = Number(env(key));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** The policy for a connection opened with this URL. */
export function sessionPolicy(url: URL): SessionPolicy {
  const show = url.searchParams.get('show');
  if (show && SHOW_ID.test(show)) {
    return {
      kind: 'show',
      showId: show,
      maxMs: setting('YAPPED_SHOW_MAX_HOURS', 6) * 3_600_000,
      idleMs: setting('YAPPED_SHOW_IDLE_MINUTES', 20) * 60_000,
      // Gemini measured $6.20 an hour over 3.6 hours of sessions (usage.jsonl, November 2026): this lets a
      // six-hour show on any voice in use finish, and stops one whose spending has run away.
      maxUsd: setting('YAPPED_SHOW_MAX_USD', 40),
      warnBeforeMs: 10 * 60_000,
      idleWarnBeforeMs: 2 * 60_000,
      warnAtShare: 0.8,
    };
  }
  return {
    kind: 'ordinary',
    showId: null,
    maxMs: Math.max(1, Number(env('YAPPED_MAX_SESSION_MINUTES')) || 30) * 60_000,
    idleMs: null,
    maxUsd: null,
    warnBeforeMs: 0,
    idleWarnBeforeMs: 0,
    warnAtShare: 1,
  };
}

/** A show's account across its connections, while this engine runs. */
interface ShowAccount {
  startedAt: number;
  /** Spent by its connections that have closed. */
  spentUsd: number;
  /** Calls of unknown cost made by its connections that have closed (never counted as $0). */
  unknownCalls?: number;
  open: number;
  lastClosedAt: number;
}
const shows = new Map<string, ShowAccount>();

/** For tests: forget every show. */
export function resetShows(): void {
  shows.clear();
}

export interface LifespanParts {
  /** Anything that changes whenever someone says or does something (the creator's voice, the cohost's, an event kept). */
  pulse: () => unknown;
  /** What this connection's voice has cost so far, in dollars (the calls of known cost). */
  spentUsd: () => number;
  /** How many of its voice's calls so far are of unknown cost: not in spentUsd, and never taken as $0. */
  unknownCalls?: () => number;
  /** Tell the creator: a health event. */
  warn: (health: HealthState) => void;
  /** End the connection, with this said to the creator. */
  end: (message: string) => void;
  /**
   * Take the cohost out of the session and stop its voice billing, the session carrying on (budget/retire.ts).
   * `signOff` is whether it has been talking in this connection and so has a line to say on the way out.
   */
  retire?: (message: string, signOff: boolean) => void;
  /**
   * Whether the cohost has said anything in this connection. Without it, anything spent is taken for
   * talk; but a service billed by the open minute (and the session before its model is known, counted as
   * one) has spent something before a word is said, and its cohost then signed off having said nothing.
   */
  talked?: () => boolean;
  log?: (entry: Record<string, unknown>) => void;
  now?: () => number;
  /** How often the idle and cost limits are looked at. */
  everyMs?: number;
  /** Leave the studio lease and the disk alone (tests of the limits alone). */
  bare?: boolean;
}

export interface Lifespan {
  policy: SessionPolicy;
  /** Look at the limits now (the timers do this by themselves). */
  check: () => void;
  /** The connection has ended: stop watching, let go of the studio, and add what it spent to its show. */
  stop: () => void;
  /** Why it ended, if a limit ended it. */
  endedBy: () => 'max' | 'idle' | 'cost' | null;
  /** Why the cohost was retired, if a cost limit retired it: the show's ceiling, or the day's or month's budget. */
  retiredBy: () => 'cost' | 'budget' | null;
}

/** Start a connection's lifespan. socket.ts calls this once, as the connection opens, and `stop` once, as it ends. */
export function startLifespan(url: URL, connectionId: string, parts: LifespanParts): Lifespan {
  const policy = sessionPolicy(url);
  const now = parts.now ?? Date.now;
  const opened = now();

  let account: ShowAccount | null = null;
  if (policy.showId) {
    const was = shows.get(policy.showId);
    // A show nobody has had open for as long as its idle limit is over: the same id later is a new show.
    account = was && (was.open > 0 || opened - was.lastClosedAt < (policy.idleMs ?? 0)) ? was : { startedAt: opened, spentUsd: 0, open: 0, lastClosedAt: 0 };
    account.open += 1;
    shows.set(policy.showId, account);
  }
  const deadline = (account?.startedAt ?? opened) + policy.maxMs;
  const release = parts.bare ? null : holdStudio(connectionId, 'live');
  const disk: DiskWatch | null = parts.bare
    ? null
    : watchDisk(process.env.YAPPED_PROJECTS ?? projectsDir, (health) => parts.warn(health));
  parts.log?.({ type: 'lifespan', kind: policy.kind, ...(policy.showId ? { show: policy.showId, showStartedAt: new Date(account!.startedAt).toISOString() } : {}), maxMinutes: Math.round(((deadline - opened) / 60_000) * 10) / 10, idleMinutes: policy.idleMs === null ? null : policy.idleMs / 60_000, maxUsd: policy.maxUsd });

  let ended: 'max' | 'idle' | 'cost' | null = null;
  let retired: 'cost' | 'budget' | null = null;
  let stopped = false;
  // What this connection is spending counts in the day's voice budget while it is open (budget/budget.ts).
  const untrack = trackOpenVoice(connectionId, parts.spentUsd);
  let lastPulse = parts.pulse();
  let activeAt = opened;
  const warned = { max: false, idle: false, cost: false, budget: false, budgetOver: false, unknown: false };
  // The show's calls of unknown cost so far: said with every figure, so a partial sum is never read as the bill.
  const unknownSoFar = () => (account?.unknownCalls ?? 0) + (parts.unknownCalls?.() ?? 0);
  const voice = (detail: string): HealthState => ({ component: 'voice', state: 'degraded', detail, at: now() });
  const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));
  const finish = (why: 'max' | 'idle' | 'cost', message: string) => {
    if (ended || stopped) return;
    ended = why;
    parts.log?.({ type: 'lifespan-end', why, message });
    parts.end(message);
  };

  const reachedCeiling = () =>
    finish(
      'max',
      policy.kind === 'show'
        ? `This show reached its ${Math.round(policy.maxMs / 3_600_000)} hour limit and its live connection was ended, so it cannot keep billing. Start a new one to carry on.`
        : `This session reached the ${Math.round(policy.maxMs / 60_000)} minute limit and was ended, so it cannot keep billing. Start a new one to carry on.`,
    );

  const check = () => {
    if (ended || stopped) return;
    const at = now();
    const pulse = parts.pulse();
    if (pulse !== lastPulse) {
      lastPulse = pulse;
      activeAt = at;
      warned.idle = false;
    }
    if (at >= deadline) return reachedCeiling();
    if (policy.warnBeforeMs && !warned.max && deadline - at <= policy.warnBeforeMs) {
      warned.max = true;
      parts.warn(voice(`The show's live connection ends in about ${minutes(deadline - at)} minutes: it has a ${Math.round(policy.maxMs / 3_600_000)} hour limit.`));
    }
    if (policy.idleMs !== null) {
      const quiet = at - activeAt;
      if (quiet >= policy.idleMs) return finish('idle', `Nothing was said for ${minutes(policy.idleMs)} minutes, so the live connection was closed and stopped billing. The recording is kept. Start it again to carry on.`);
      if (!warned.idle && quiet >= policy.idleMs - policy.idleWarnBeforeMs) {
        warned.idle = true;
        parts.warn(voice(`Nothing has been said for ${minutes(quiet)} minutes. The live connection closes in ${minutes(policy.idleMs - quiet)} if it stays quiet.`));
      }
    }
    if (retired) return; // its voice is closed: nothing more is spent, so there is nothing more to count
    if (policy.maxUsd !== null) {
      const spent = (account?.spentUsd ?? 0) + parts.spentUsd();
      const unknown = unknownSoFar();
      const cost = `$${spent.toFixed(2)}${unknown > 0 ? ` + ${unknown} call${unknown === 1 ? '' : 's'} of unknown cost` : ''}`;
      if (spent >= policy.maxUsd && parts.retire) return retire('cost', `The live voice has cost about ${cost} this show, its $${policy.maxUsd.toFixed(2)} limit, so the cohost is sitting out the rest of it and nothing more is billed. The recording and the game carry on.`);
      if (spent >= policy.maxUsd) return finish('cost', `The live voice has cost about ${cost} this show, its $${policy.maxUsd.toFixed(2)} limit, so the connection was ended. The recording is kept.`);
      if (!warned.cost && spent >= policy.maxUsd * policy.warnAtShare) {
        warned.cost = true;
        parts.warn(voice(`The live voice has cost about ${cost} this show, of a $${policy.maxUsd.toFixed(2)} limit.`));
      }
      // Calls whose cost is not known cannot be held to the limit: said once, so the figure is not trusted as the whole bill.
      if (unknown > 0 && !warned.unknown) {
        warned.unknown = true;
        parts.warn(voice(`${unknown} call${unknown === 1 ? '' : 's'} of the live voice this show ${unknown === 1 ? 'is' : 'are'} of unknown cost (a model with no price here, or a reply without its counts): the $${policy.maxUsd.toFixed(2)} limit counts only the $${spent.toFixed(2)} that is known, so the real spend is higher.`));
      }
    }
    // The day's and month's live-voice budget, across every connection (budget/budget.ts).
    const budget = spendStatus('voice', at);
    if (budget.level === 'over') {
      if (parts.retire) return retire('budget', spentSentence(budget));
      if (!warned.budgetOver) {
        warned.budgetOver = true;
        parts.warn({ component: 'spending', state: 'down', detail: spentSentence(budget), at });
      }
    } else if (budget.level === 'warn' && !warned.budget) {
      warned.budget = true;
      parts.warn({ component: 'spending', state: 'degraded', detail: `${budget.detail} Near the ${budget.period === 'month' ? "month's" : "day's"} budget: once it is spent the cohost sits out and the recording carries on.`, at });
    }
  };

  const retire = (why: 'cost' | 'budget', message: string) => {
    if (retired || ended || stopped) return;
    retired = why;
    parts.log?.({ type: 'lifespan-retire', why, message });
    // It has a line to say on the way out only if it has been talking in this connection.
    parts.retire!(message, parts.talked ? parts.talked() : parts.spentUsd() > 0);
  };

  // The ceiling is a timer of its own, so it ends exactly when it always did; the rest is looked at every
  // few seconds. When it fires the connection ends, whatever the wall clock says: a timer counts on a
  // clock that only goes forward, and asking Date.now() again let a time sync that set the clock back a
  // little skip the ceiling for good (an ordinary session has nothing else that looks again).
  const ceiling = setTimeout(reachedCeiling, Math.max(0, deadline - now()));
  // (An ordinary session is looked at too, now that the day's voice budget counts for every connection.)
  const watch = setInterval(check, parts.everyMs ?? 5000);
  watch.unref();
  // And once now: a connection opened over a spent budget retires its cohost before it is even open (it
  // has said nothing, so it leaves without a line), rather than talking and billing until the first look.
  // (Just after this returns, so whatever it does finds the caller's lifespan made.)
  queueMicrotask(check);

  return {
    policy,
    check,
    endedBy: () => ended,
    retiredBy: () => retired,
    stop() {
      if (stopped) return;
      stopped = true;
      clearTimeout(ceiling);
      clearInterval(watch);
      untrack();
      disk?.stop();
      release?.();
      if (account) {
        account.spentUsd += parts.spentUsd();
        account.unknownCalls = (account.unknownCalls ?? 0) + (parts.unknownCalls?.() ?? 0);
        account.open -= 1;
        account.lastClosedAt = now();
      }
    },
  };
}
