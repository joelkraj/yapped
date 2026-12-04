import type { DiscoveredAccount, DiscoveryReport, PublishPlatform } from '@yapped/shared';
import { holdForAccount } from './dispatch.js';
import type { Outbox } from './outbox.js';
import { isPlatform, type Profiles } from './profiles.js';
import { API } from './provider.js';

type Fetch = typeof fetch;

/**
 * Read-only discovery: ask Upload-Post which of its profiles exist and which platform accounts are
 * connected under each, and compare that with the destinations kept here.
 *
 * It only ever reads (one GET). Nothing is written to Upload-Post. Without `record` it writes nothing here
 * either and only reports what it would change. With `record` it writes what it saw into the destinations:
 * this is the only way a destination becomes "connected". A different account behind a destination holds
 * the work bound to the old one; a new handle on the same account id is a rename and holds nothing.
 *
 * The reply's shape is read loosely, because it has not been checked against the real service from this
 * computer: an account is an object under `social_accounts`, keyed by platform; an empty string or null
 * there means nothing is connected.
 */

interface UsersBody {
  profiles?: { username?: string; social_accounts?: Record<string, unknown> }[];
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export function readAccounts(body: unknown): { profiles: string[]; accounts: DiscoveredAccount[] } {
  const list = (body as UsersBody)?.profiles ?? (Array.isArray(body) ? (body as UsersBody['profiles']) : []) ?? [];
  const profiles: string[] = [];
  const accounts: DiscoveredAccount[] = [];
  for (const p of list) {
    const name = str(p?.username);
    if (!name) continue;
    profiles.push(name);
    for (const [platform, raw] of Object.entries(p.social_accounts ?? {})) {
      if (!isPlatform(platform) || !raw || typeof raw !== 'object') continue;
      const a = raw as Record<string, unknown>;
      const accountId = str(a.id) ?? str(a.account_id) ?? str(a.user_id) ?? str(a.channel_id) ?? str(a.open_id);
      const handle = str(a.username) ?? str(a.handle);
      const displayName = str(a.display_name) ?? str(a.name);
      const reauth = a.reauth_required === true || a.needs_reauth === true || a.status === 'reauth_required' || a.status === 'expired';
      const gone = a.connected === false || a.status === 'disconnected';
      accounts.push({ uploadPostProfile: name, platform, ...(accountId ? { accountId } : {}), ...(handle ? { handle } : {}), ...(displayName ? { displayName } : {}), state: gone ? 'disconnected' : reauth ? 'reauth-required' : 'connected' });
    }
  }
  return { profiles, accounts };
}

export async function discover(deps: { profiles: Profiles; outbox: Outbox; apiKey?: string; doFetch: Fetch; now?: () => number }, opts: { record?: boolean; timeoutMs?: number } = {}): Promise<DiscoveryReport> {
  const at = new Date(deps.now?.() ?? Date.now()).toISOString();
  const destinations = await deps.profiles.destinations();
  const empty = (error: string): DiscoveryReport => ({ at, ok: false, error, uploadPostProfiles: [], accounts: [], destinations: [], unclaimed: [], recorded: false });
  if (!deps.apiKey) return empty('Posting is not set up: there is no Upload-Post API key.');
  let body: unknown;
  try {
    const res = await deps.doFetch(`${API}/uploadposts/users`, { headers: { Authorization: `Apikey ${deps.apiKey}` }, signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000) });
    if (res.status === 401) return empty('Upload-Post refused the API key.');
    if (!res.ok) return empty(`Upload-Post answered ${res.status}.`);
    body = await res.json();
  } catch (err) {
    return empty(`Upload-Post could not be reached: ${err instanceof Error ? err.message : String(err)}`);
  }
  const seen = readAccounts(body);
  const report: DiscoveryReport = { at, ok: true, uploadPostProfiles: seen.profiles, accounts: seen.accounts, destinations: [], unclaimed: [], recorded: !!opts.record };
  const named = new Set<string>();
  for (const d of destinations) {
    if (!d.uploadPostProfile) {
      report.destinations.push({ id: d.id, profileId: d.profileId, platform: d.platform, before: d.health.state, after: d.health.state, change: 'none', detail: 'No Upload-Post profile is named for it.', held: [] });
      continue;
    }
    named.add(d.uploadPostProfile);
    const account = seen.accounts.find((a) => a.uploadPostProfile === d.uploadPostProfile && a.platform === d.platform);
    const profileThere = seen.profiles.includes(d.uploadPostProfile);
    const after = account?.state ?? 'disconnected';
    const sameId = !!d.accountId && !!account?.accountId && d.accountId === account.accountId;
    const otherId = !!d.accountId && !!account?.accountId && d.accountId !== account.accountId;
    const newHandle = !!d.handle && !!account?.handle && d.handle !== account.handle;
    const change: DiscoveryReport['destinations'][number]['change'] = !account
      ? 'not-found'
      : otherId || (newHandle && !sameId)
        ? 'replaced'
        : newHandle
          ? 'renamed'
          : after === 'reauth-required'
            ? 'reauth-required'
            : after === 'disconnected'
              ? 'disconnected'
              : d.health.state === 'connected' && d.health.source === 'discovery'
                ? 'none'
                : 'connected';
    const detail = !account
      ? profileThere
        ? `Upload-Post has the profile ${d.uploadPostProfile}, but no ${d.platform} account is connected under it.`
        : `Upload-Post has no profile called ${d.uploadPostProfile}.`
      : change === 'replaced'
        ? `A different ${d.platform} account (${account.handle ?? account.accountId ?? 'unnamed'}) is now connected under ${d.uploadPostProfile}.`
        : change === 'renamed'
          ? `The same account, now called ${account.handle}.`
          : `${d.platform} ${account.handle ? `@${account.handle} ` : ''}is ${after === 'connected' ? 'connected' : after === 'reauth-required' ? 'connected but needs signing in again' : 'disconnected'} under ${d.uploadPostProfile}.`;
    let held: string[] = [];
    if (opts.record) {
      const observed = await deps.profiles.observe(d.id, {
        ...(account?.accountId ? { accountId: account.accountId } : {}),
        ...(account?.handle ? { handle: account.handle } : {}),
        health: { state: after, source: 'discovery', checkedAt: at, detail },
      });
      if (observed.replaced) held = (await holdForAccount(deps.outbox, d.id)).map((i) => i.plan.id);
    }
    report.destinations.push({ id: d.id, profileId: d.profileId, platform: d.platform as PublishPlatform, uploadPostProfile: d.uploadPostProfile, before: d.health.state, after, ...(account?.accountId ? { accountId: account.accountId } : {}), ...(account?.handle ? { handle: account.handle } : {}), change, detail, held });
  }
  report.unclaimed = seen.profiles.filter((p) => !named.has(p));
  return report;
}
