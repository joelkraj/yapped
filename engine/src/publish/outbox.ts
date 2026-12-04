import { createHash, randomUUID } from 'node:crypto';
import type { AccountBinding, DispatchControl, HoldReason, OutboxItem, OutboxState, OutboxSummary, PublicationPlan, SubmissionAttempt, SubmissionIds } from '@yapped/shared';
import { JsonStore, OWNER, alive } from './store.js';

/**
 * The outbox: one item per plan (one asset, one revision of its words, one destination), each moving
 * through this computer's own states.
 *
 * Every change is a whole-record write under the store's lock, and only the moves in NEXT are allowed,
 * so a stale writer cannot drag an item backwards (a late "failed" cannot undo "published"). Sending
 * starts with a claim: the item goes from ready to submitting with the claimer's name and a lease, and
 * the exact ids the request will carry are already in the record by then. A second dispatcher, in this
 * process or another, finds it submitting and leaves it alone.
 */

export const sha256 = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

/** Upload-Post replays the original job for a key it has seen in the last 24 hours. */
export const IDEMPOTENCY_WINDOW_MS = 24 * 3_600_000;
/** Resending under the same key stops an hour before the window closes, so clock drift cannot push a resend past it. */
export const WINDOW_MARGIN_MS = 3_600_000;
/** How many times one submission is sent before it waits for a person. */
export const MAX_TRIES = 5;

/** The moves an item may make. Anything else is refused. */
export const NEXT: Record<OutboxState, OutboxState[]> = {
  draft: ['ready', 'blocked', 'cancelled'],
  ready: ['submitting', 'blocked', 'cancelled'],
  // Back to ready only when the provider said, before accepting anything, to come back later.
  submitting: ['remotely-scheduled', 'processing', 'published', 'failed', 'blocked', 'outcome-unknown', 'ready'],
  processing: ['processing', 'remotely-scheduled', 'published', 'failed', 'outcome-unknown'],
  // Cancelled from here only on the provider's word (someone cancelled it on Upload-Post's side).
  'remotely-scheduled': ['remotely-scheduled', 'processing', 'published', 'failed', 'outcome-unknown', 'cancel-requested', 'blocked', 'cancelled'],
  'outcome-unknown': ['outcome-unknown', 'submitting', 'remotely-scheduled', 'processing', 'published', 'failed', 'cancelled'],
  failed: ['ready', 'cancelled'],
  // A held item whose job the provider still has can still be published or failed by the provider.
  blocked: ['blocked', 'ready', 'cancelled', 'cancel-requested', 'remotely-scheduled', 'processing', 'published', 'failed', 'outcome-unknown'],
  'cancel-requested': ['cancel-requested', 'cancelled', 'published', 'failed', 'outcome-unknown', 'remotely-scheduled', 'processing'],
  published: [],
  cancelled: [],
};

/** States in which the provider may hold the post and could still publish it. */
export const REMOTE: OutboxState[] = ['remotely-scheduled', 'processing', 'cancel-requested'];
/** States that are finished for good. */
export const SETTLED: OutboxState[] = ['published', 'cancelled'];

export class TransitionRefused extends Error {
  constructor(
    public id: string,
    public from: OutboxState,
    public to: OutboxState,
  ) {
    super(`Publication ${id} cannot go from ${from} to ${to}.`);
  }
}

export interface OutboxOptions {
  now?: () => number;
  /** How long a claim holds before another dispatcher may treat its sender as gone. */
  leaseMs?: number;
}

const HISTORY = 60;
const CONTROL = 'control.json';
const itemPath = (id: string) => `outbox/${id}.json`;

/** The ids a submission goes out with. Written into the record before any request carries them. */
export function mintSubmission(plan: PublicationPlan, n: number, at: string): SubmissionIds {
  return {
    n,
    idempotencyKey: `yapped-${plan.id}-${n}`,
    clientRequestId: randomUUID(),
    // Unique to this plan, and still says which Short it is when read on Upload-Post's side.
    externalId: `${plan.key}#${plan.id}`,
    writtenAt: at,
  };
}

/** Move an item, if the move is allowed, and remember why. */
export function move(item: OutboxItem, to: OutboxState, why: string, at: string) {
  if (!NEXT[item.state].includes(to)) throw new TransitionRefused(item.plan.id, item.state, to);
  item.history.push({ at, from: item.state, to, why });
  if (item.history.length > HISTORY) item.history.splice(0, item.history.length - HISTORY);
  item.state = to;
  item.rev += 1;
  item.updatedAt = at;
}

const emptyControl = (): DispatchControl => ({ v: 1, paused: false, migrations: {} });

/** What several reads and writes see while they hold the lock together. */
export interface OutboxTx {
  now: number;
  at: string;
  get(id: string): Promise<OutboxItem | undefined>;
  list(): Promise<OutboxItem[]>;
  put(item: OutboxItem): Promise<void>;
  control(): Promise<DispatchControl>;
  putControl(control: DispatchControl): Promise<void>;
}

export class Outbox {
  constructor(
    readonly store: JsonStore,
    private opts: OutboxOptions = {},
  ) {}

  now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  iso(ms = this.now()): string {
    return new Date(ms).toISOString();
  }

  get leaseMs(): number {
    return this.opts.leaseMs ?? 20 * 60_000;
  }

  get(id: string): Promise<OutboxItem | undefined> {
    return this.store.read<OutboxItem>(itemPath(id));
  }

  async list(): Promise<{ items: OutboxItem[]; corrupt: string[] }> {
    const { records, corrupt } = await this.store.list<OutboxItem>('outbox');
    return { items: records, corrupt };
  }

  async control(): Promise<DispatchControl> {
    return { ...emptyControl(), ...(await this.store.read<DispatchControl>(CONTROL)) };
  }

  /** Several reads and writes as one change. */
  atomically<T>(work: (tx: OutboxTx) => Promise<T>): Promise<T> {
    return this.store.locked(async () => {
      const now = this.now();
      const tx: OutboxTx = {
        now,
        at: this.iso(now),
        get: (id) => this.store.read<OutboxItem>(itemPath(id)),
        list: async () => (await this.store.list<OutboxItem>('outbox')).records,
        put: (item) => this.store.write(itemPath(item.plan.id), item),
        control: async () => ({ ...emptyControl(), ...(await this.store.read<DispatchControl>(CONTROL)) }),
        putControl: (control) => this.store.write(CONTROL, control),
      };
      return work(tx);
    });
  }

  /** A new item for a plan. A plan that already has one keeps it: approving the same thing twice makes one item. */
  create(plan: PublicationPlan, init: { state: 'ready' | 'draft' | 'blocked'; binding?: AccountBinding; hold?: OutboxItem['hold']; why: string }) {
    return this.atomically((tx) => this.createIn(tx, plan, init));
  }

  async createIn(tx: OutboxTx, plan: PublicationPlan, init: { state: 'ready' | 'draft' | 'blocked'; binding?: AccountBinding; hold?: OutboxItem['hold']; why: string }) {
    const existing = await tx.get(plan.id);
    if (existing) return { item: existing, created: false };
    if (init.state === 'ready' && !init.binding) throw new Error(`Publication ${plan.id} cannot be ready without an account.`);
    const item: OutboxItem = {
      v: 1,
      plan,
      ...(init.binding ? { binding: init.binding } : {}),
      ...(plan.origin === 'new' ? { submission: mintSubmission(plan, 1, tx.at) } : {}),
      state: init.state,
      rev: 1,
      attempts: [],
      ...(init.hold ? { hold: init.hold } : {}),
      checks: 0,
      history: [{ at: tx.at, from: null, to: init.state, why: init.why }],
      createdAt: tx.at,
      updatedAt: tx.at,
    };
    await tx.put(item);
    return { item, created: true };
  }

  /** Change an item under the lock. `from` names the states the change was decided in; any other state refuses it. */
  transition(id: string, to: OutboxState, why: string, opts: { from?: OutboxState[]; patch?: (item: OutboxItem, at: string) => void } = {}): Promise<OutboxItem> {
    return this.atomically(async (tx) => {
      const item = await tx.get(id);
      if (!item) throw new Error(`No publication ${id}.`);
      if (opts.from && !opts.from.includes(item.state)) throw new TransitionRefused(id, item.state, to);
      opts.patch?.(item, tx.at);
      move(item, to, why, tx.at);
      await tx.put(item);
      return item;
    });
  }

  /** Change an item's other fields without moving it. */
  touch(id: string, patch: (item: OutboxItem, at: string) => void): Promise<OutboxItem> {
    return this.atomically(async (tx) => {
      const item = await tx.get(id);
      if (!item) throw new Error(`No publication ${id}.`);
      patch(item, tx.at);
      item.rev += 1;
      item.updatedAt = tx.at;
      await tx.put(item);
      return item;
    });
  }

  /** Whether the outbox may send anything right now, and if not, why. */
  static stopped(control: DispatchControl, now: number): string {
    if (control.paused) return 'Sending is paused.';
    if (control.authBlocked) return `Upload-Post refused the API key: ${control.authBlocked.detail}`;
    if (control.notBefore && Date.parse(control.notBefore) > now) return `Upload-Post asked to wait until ${control.notBefore}.`;
    return '';
  }

  /**
   * Take a ready item for sending. Returns null when it is not this caller's to send: someone else has it,
   * it is not ready, it is waiting out a backoff, or sending is stopped. On success the record already holds
   * the attempt with the ids it will carry, before any request is made.
   */
  claim(id: string): Promise<OutboxItem | null> {
    return this.atomically(async (tx) => {
      const item = await tx.get(id);
      if (!item || item.state !== 'ready' || !item.binding || !item.submission) return null;
      if (Outbox.stopped(await tx.control(), tx.now)) return null;
      if (item.nextAttemptAt && Date.parse(item.nextAttemptAt) > tx.now) return null;
      this.begin(item, tx, 'claimed for sending');
      await tx.put(item);
      return item;
    });
  }

  /**
   * Send an unknown outcome again under the same ids. Only inside the provider's idempotency window, where a
   * resend replays the original job if there was one; never for a plan someone tried to cancel, never for a
   * migrated record (its request cannot be rebuilt exactly), and not more than MAX_TRIES times.
   */
  resend(id: string, why: string): Promise<OutboxItem | null> {
    return this.atomically(async (tx) => {
      const item = await tx.get(id);
      if (!item || item.state !== 'outcome-unknown' || !this.canResend(item, tx.now)) return null;
      if (Outbox.stopped(await tx.control(), tx.now)) return null;
      this.begin(item, tx, why);
      await tx.put(item);
      return item;
    });
  }

  canResend(item: OutboxItem, now: number): boolean {
    const s = item.submission;
    if (item.plan.origin !== 'new' || item.cancelAskedAt || !s?.firstSentAt || !item.binding) return false;
    if (now - Date.parse(s.firstSentAt) >= IDEMPOTENCY_WINDOW_MS - WINDOW_MARGIN_MS) return false;
    return item.attempts.filter((a) => a.kind === 'upload' && a.n === s.n).length < MAX_TRIES;
  }

  private begin(item: OutboxItem, tx: OutboxTx, why: string) {
    const s = item.submission!;
    s.firstSentAt ??= tx.at;
    const attempt: SubmissionAttempt = { n: s.n, kind: 'upload', idempotencyKey: s.idempotencyKey, clientRequestId: s.clientRequestId, startedAt: tx.at, outcome: 'pending' };
    item.attempts.push(attempt);
    item.claim = { owner: OWNER, pid: process.pid, at: tx.at, until: this.iso(tx.now + this.leaseMs) };
    delete item.nextAttemptAt;
    move(item, 'submitting', why, tx.at);
  }

  /** Whether the sender holding an item's claim has gone (its lease ran out, or its process is not running). */
  claimLapsed(item: OutboxItem, now = this.now()): boolean {
    if (!item.claim) return true;
    if (Date.parse(item.claim.until) <= now) return true;
    // Our own pid from an earlier boot, or another process that is no longer running.
    if (item.claim.owner !== OWNER && (item.claim.pid === process.pid || !alive(item.claim.pid))) return true;
    return false;
  }

  /**
   * Make a definitely failed or a resolved held item ready again. A definite failure gets a new submission
   * (new ids): the provider said no, so the old key would only replay that no. A hold that stopped it before
   * anything was accepted keeps its ids.
   */
  retry(id: string, why: string): Promise<OutboxItem> {
    return this.atomically(async (tx) => {
      const item = await tx.get(id);
      if (!item) throw new Error(`No publication ${id}.`);
      if (item.plan.origin !== 'new') throw new Error('A migrated record is only reconciled, never sent again by itself.');
      if (item.state === 'failed') {
        if (!item.failure?.definite) throw new Error('That one may have gone out: it is checked, not sent again.');
        item.submission = mintSubmission(item.plan, (item.submission?.n ?? 0) + 1, tx.at);
        delete item.failure;
      } else if (item.state === 'blocked') {
        const reason = item.hold?.reason;
        if (reason !== 'auth' && reason !== 'refused' && reason !== 'unconfigured' && reason !== 'disconnected') throw new Error(item.hold?.action ?? 'That one is held.');
        // Trying again an item held for a refused key is the person saying the key is fixed. Leaving the
        // outbox-wide block in place would make it "ready" and still never sent, with everything else.
        if (reason === 'auth') {
          const control = await tx.control();
          if (control.authBlocked) {
            delete control.authBlocked;
            await tx.putControl(control);
          }
        }
        delete item.hold;
      } else throw new TransitionRefused(id, item.state, 'ready');
      delete item.nextAttemptAt;
      move(item, 'ready', why, tx.at);
      await tx.put(item);
      return item;
    });
  }

  /** Hold an item for a person: it is not sent until they act. */
  hold(id: string, reason: HoldReason, detail: string, action: string, from: OutboxState[], remoteJobId?: string): Promise<OutboxItem> {
    return this.transition(id, 'blocked', detail, {
      from,
      patch: (item, at) => {
        item.hold = { reason, detail, action, since: at, ...(remoteJobId ? { remoteJobId } : {}) };
        delete item.claim;
      },
    });
  }

  /** Stop or restart sending. Work the provider already holds is not touched by this. */
  setPaused(paused: boolean): Promise<DispatchControl> {
    return this.atomically(async (tx) => {
      const control = await tx.control();
      control.paused = paused;
      if (paused) control.pausedAt = tx.at;
      else delete control.pausedAt;
      await tx.putControl(control);
      return control;
    });
  }

  /** Stop all sending for a refused key. The key's tag (a short hash, never the key) lets a changed key lift it. */
  blockAuth(detail: string, keyTag?: string): Promise<DispatchControl> {
    return this.atomically(async (tx) => {
      const control = await tx.control();
      control.authBlocked ??= { at: tx.at, detail, ...(keyTag ? { keyTag } : {}) };
      await tx.putControl(control);
      return control;
    });
  }

  clearAuth(): Promise<DispatchControl> {
    return this.atomically(async (tx) => {
      const control = await tx.control();
      delete control.authBlocked;
      await tx.putControl(control);
      return control;
    });
  }

  /** The provider asked for a pause: nothing goes to it before then. A later time wins over an earlier one. */
  waitUntil(ms: number): Promise<DispatchControl> {
    return this.atomically(async (tx) => {
      const control = await tx.control();
      if (!control.notBefore || Date.parse(control.notBefore) < ms) control.notBefore = this.iso(ms);
      await tx.putControl(control);
      return control;
    });
  }

  async summary(): Promise<OutboxSummary> {
    const [{ items, corrupt }, control] = await Promise.all([this.list(), this.control()]);
    const count = (...states: OutboxState[]) => items.filter((i) => states.includes(i.state)).length;
    return {
      paused: control.paused,
      ...(control.authBlocked ? { authBlocked: { at: control.authBlocked.at, detail: control.authBlocked.detail } } : {}),
      ...(control.notBefore && Date.parse(control.notBefore) > this.now() ? { notBefore: control.notBefore } : {}),
      local: count('draft', 'ready', 'submitting'),
      remote: items
        .filter((i) => REMOTE.includes(i.state) || (i.state === 'blocked' && i.hold?.remoteJobId))
        .map((i) => ({
          id: i.plan.id,
          key: i.plan.key,
          platform: i.plan.platform,
          profileId: i.plan.profileId,
          ...(i.plan.scheduledAt ? { scheduledAt: i.plan.scheduledAt } : {}),
          ...(i.provider?.jobId ? { jobId: i.provider.jobId } : {}),
          state: i.state,
        })),
      unknown: count('outcome-unknown'),
      blocked: count('blocked'),
      failed: count('failed'),
      published: count('published'),
      corrupt,
    };
  }
}
