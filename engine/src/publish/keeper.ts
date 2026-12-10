import fs from 'node:fs';
import path from 'node:path';
import type { DiscoveryReport } from '@yapped/shared';
import { projectsDir } from '../config.js';
import { env as readEnv } from '../env.js';

/**
 * The publish keeper: what was approved (by Joel's tap or by a show's autopilot) goes out at its time, and
 * what Upload-Post holds is followed up, without the Publish tab being open.
 *
 * Before its first contact with Upload-Post it runs the existing read-only account check itself (one GET of
 * the profile list, recorded the way Publish's "Check accounts" records it), logs what it saw and keeps the
 * result in projects/_publishing/keeper.json. If that check fails it posts nothing and says why, and tries the
 * check again an hour later. A check Joel runs himself (the Publish tab or the publish-discover script) is
 * recorded in the same file, so a good one also lets the keeper work and a failed one stops it.
 *
 * Each run touches Upload-Post only while the outbox holds a post that is not final. Runs never overlap, the
 * timer never keeps the engine up, and nothing starts under the test runner unless a test asks for it. It
 * prints nothing on stdout: what it has to say goes to stderr. YAPPED_PUBLISH_KEEPER=off switches it off.
 *
 * Reading the keeper's state reads one small file with plain fs: it never opens the publishing records
 * (opening them carries the old posts file over, once), so asking how the keeper stands changes nothing.
 */

type Env = (name: string) => string | undefined;

export type KeeperState =
  /** YAPPED_PUBLISH_KEEPER=off. */
  | 'off'
  /** No Upload-Post key: there is nothing to post with. */
  | 'no-key'
  /** No account check recorded yet: the keeper runs one before it sends anything. */
  | 'unchecked'
  /** The last account check failed: nothing is sent until one passes. */
  | 'refused'
  | 'on';

export interface AccountCheck {
  at: string;
  ok: boolean;
  /** Who ran it: the keeper by itself, or Joel (the Publish tab's check, or the publish-discover script). */
  by: 'keeper' | 'account-check';
  error?: string;
  /** Upload-Post profiles the key reaches. */
  profiles: number;
  /** Destinations here that the check found connected, of those that name an Upload-Post profile. */
  connected: number;
  named: number;
}

export interface KeeperFile {
  v: 1;
  check?: AccountCheck;
}

export const RECHECK_MS = 60 * 60_000;
const DEFAULT_MINUTES = 5;

export const keeperFile = (root: string = path.join(projectsDir, '_publishing')) => path.join(root, 'keeper.json');

/** What the keeper has recorded. An unreadable or missing file is no record. */
export function readKeeper(root?: string): KeeperFile | null {
  try {
    const raw = JSON.parse(fs.readFileSync(keeperFile(root), 'utf8')) as KeeperFile;
    if (raw?.v !== 1 || (raw.check && (typeof raw.check.ok !== 'boolean' || typeof raw.check.at !== 'string'))) return null;
    return raw;
  } catch {
    return null;
  }
}

function writeKeeper(file: KeeperFile, root?: string) {
  const to = keeperFile(root);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const tmp = `${to}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(file, null, 2));
  fs.renameSync(tmp, to);
}

/**
 * Keep the result of an account check that was run to be recorded (the keeper's own, Publish's "Check
 * accounts", the script with --record). The latest one decides: a pass lets the keeper send, a failure stops
 * it until the next pass. A look-only check stored nothing, so its callers do not note it.
 */
export function noteAccountCheck(report: DiscoveryReport, by: AccountCheck['by'] = 'account-check', root?: string): AccountCheck {
  const named = report.destinations.filter((d) => d.uploadPostProfile);
  const check: AccountCheck = {
    at: report.at,
    ok: report.ok,
    by,
    ...(report.error ? { error: report.error } : {}),
    profiles: report.uploadPostProfiles.length,
    connected: named.filter((d) => d.after === 'connected').length,
    named: named.length,
  };
  writeKeeper({ ...(readKeeper(root) ?? { v: 1 }), v: 1, check }, root);
  return check;
}

const isOff = (get: Env) => get('YAPPED_PUBLISH_KEEPER')?.toLowerCase() === 'off';

/** How the keeper stands. Reads the keeper's file only; never opens the publishing records. */
export function keeperState(get: Env = readEnv, root?: string): KeeperState {
  if (isOff(get)) return 'off';
  if (!get('UPLOAD_POST_API_KEY')) return 'no-key';
  const check = readKeeper(root)?.check;
  if (!check) return 'unchecked';
  return check.ok ? 'on' : 'refused';
}

/** The keeper's state in one line, for the Publish screen. */
export function keeperLine(get: Env = readEnv, root?: string): { state: KeeperState; line: string; check?: AccountCheck } {
  const state = keeperState(get, root);
  const check = readKeeper(root)?.check;
  const when = check ? new Date(check.at).toLocaleString() : '';
  const line =
    state === 'off'
      ? 'The keeper is off (YAPPED_PUBLISH_KEEPER=off): approved posts go out only while this tab is open.'
      : state === 'no-key'
        ? 'The keeper has nothing to post with: there is no Upload-Post key.'
        : state === 'unchecked'
          ? 'The keeper checks the accounts with Upload-Post (read only) before it sends anything.'
          : state === 'refused'
            ? `The keeper sends nothing: the account check of ${when} failed (${check?.error ?? 'no reason given'}). It tries again within the hour, or run Check accounts.`
            : `The keeper sends approved and autopilot posts at their times without this tab (accounts checked ${when}: ${check!.connected} of ${check!.named} destinations connected).`;
  return { state, line, ...(check ? { check } : {}) };
}

export interface KeeperDeps {
  env?: Env;
  /** Where keeper.json is kept: the publishing folder. */
  root?: string;
  now?: () => number;
  /** Writes a line to stderr by default. Never stdout. */
  log?: (line: string) => void;
  /** The read-only account check, recorded. Default: discovery with record, as the Publish tab runs it. */
  check?: () => Promise<DiscoveryReport>;
  /** How long a failed check stands before the next try. */
  recheckMs?: number;
}

const stderr = (line: string) => console.error(`[publish keeper] ${line}`);

async function defaultCheck(get: Env): Promise<DiscoveryReport> {
  // A test that did not hand in its own check never reaches the real Upload-Post.
  if (process.env.NODE_TEST_CONTEXT) throw new Error('the real account check is never run under the test runner');
  const [{ publishing }, { discover }] = await Promise.all([import('./service.js'), import('./discovery.js')]);
  const pub = await publishing();
  const apiKey = get('UPLOAD_POST_API_KEY');
  return discover({ profiles: pub.profiles, outbox: pub.outbox, ...(apiKey ? { apiKey } : {}), doFetch: (...args) => fetch(...args) }, { record: true });
}

let checking: Promise<AccountCheck> | null = null;

/**
 * The gate before any unattended contact with Upload-Post. With no check on record (or a failed one older
 * than an hour) it runs the read-only account check once, logs it and records it. It answers whether posting
 * may go ahead, and why not. With the keeper off, or no key, it does not stand in the way: off is Joel's
 * own choice of the old behaviour, and without a key nothing can be sent anyway (approve says so).
 */
export async function accountCheckFirst(deps: KeeperDeps = {}): Promise<{ ok: true } | { ok: false; why: string }> {
  const get = deps.env ?? readEnv;
  const log = deps.log ?? stderr;
  const now = deps.now ?? Date.now;
  const state = keeperState(get, deps.root);
  if (state === 'off' || state === 'no-key' || state === 'on') return { ok: true };
  const last = readKeeper(deps.root)?.check;
  if (state === 'refused' && last && now() - Date.parse(last.at) < (deps.recheckMs ?? RECHECK_MS)) return { ok: false, why: `the account check of ${last.at} failed: ${last.error ?? 'no reason given'}` };
  checking ??= (async () => {
    let report: DiscoveryReport;
    try {
      report = await (deps.check ?? (() => defaultCheck(get)))();
    } catch (err) {
      const at = new Date(now()).toISOString();
      report = { at, ok: false, error: `the check could not run: ${err instanceof Error ? err.message : String(err)}`, uploadPostProfiles: [], accounts: [], destinations: [], unclaimed: [], recorded: false };
    }
    const check = noteAccountCheck(report, 'keeper', deps.root);
    const why = (check.error ?? 'no reason given').replace(/\.$/, '');
    log(
      check.ok
        ? `Checked the accounts with Upload-Post (read only, recorded): ${check.profiles} profile${check.profiles === 1 ? '' : 's'} reached, ${check.connected} of ${check.named} destinations connected. Approved posts now go out at their times.`
        : `Checked the accounts with Upload-Post and it failed: ${why}. Nothing is posted until a check passes; the next try is in an hour.`,
    );
    return check;
  })().finally(() => {
    checking = null;
  });
  const check = await checking;
  return check.ok ? { ok: true } : { ok: false, why: `the account check failed: ${check.error ?? 'no reason given'}` };
}

export interface KeeperOptions extends KeeperDeps {
  /** How often it looks. Default YAPPED_PUBLISH_KEEPER_MINUTES (5), at least 1 minute. */
  everyMs?: number;
  /** Send what is ready and follow up what Upload-Post holds. Default posting.ts's lookAfterOutbox. */
  lookAfter?: () => Promise<void>;
  /** Whether a post is not final yet. Default posting.ts's openWork. */
  openWork?: () => Promise<boolean>;
  /** Run under the test runner too. Only tests set it. */
  underTest?: boolean;
  /** Timers to use (a test's fake clock). */
  timers?: { setInterval: typeof setInterval; clearInterval: typeof clearInterval };
}

/** How often the keeper looks, from the settings. */
export function keeperEveryMs(get: Env = readEnv): number {
  const minutes = Number(get('YAPPED_PUBLISH_KEEPER_MINUTES'));
  return Math.round(Math.min(60, Math.max(1, Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_MINUTES)) * 60_000);
}

/**
 * Start the keeper. Call it from the engine's listen callback only. Returns a stop function. Under the
 * test runner, or with YAPPED_PUBLISH_KEEPER=off, nothing starts (and stop does nothing).
 */
export function startPublishKeeper(opts: KeeperOptions = {}): () => void {
  const get = opts.env ?? readEnv;
  if ((process.env.NODE_TEST_CONTEXT && !opts.underTest) || isOff(get)) return () => undefined;
  const log = opts.log ?? stderr;
  const lookAfter = opts.lookAfter ?? (async () => (await import('../posting.js')).lookAfterOutbox());
  const openWork = opts.openWork ?? (async () => (await import('../posting.js')).openWork());
  let running = false;
  let lastFailure = '';
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const state = keeperState(get, opts.root);
      if (state === 'off' || state === 'no-key') return;
      const gate = await accountCheckFirst({ ...opts, env: get, log });
      if (!gate.ok) return;
      if (!(await openWork())) return;
      await lookAfter();
      lastFailure = '';
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      // Said once, not every five minutes; the next run is still made.
      if (why !== lastFailure) log(`Looking after the outbox failed: ${why}. It tries again at the next look.`);
      lastFailure = why;
    } finally {
      running = false;
    }
  };
  const timers = opts.timers ?? { setInterval, clearInterval };
  const handle = timers.setInterval(() => void run(), opts.everyMs ?? keeperEveryMs(get));
  (handle as { unref?: () => void }).unref?.();
  return () => timers.clearInterval(handle);
}
