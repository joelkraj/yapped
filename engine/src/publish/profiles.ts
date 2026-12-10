import type { CapabilitySnapshot, ConnectionHealth, ContentKind, CreatorProfile, Destination, ProfileStanding, PublishPlatform } from '@yapped/shared';
import { PUBLISH_PLATFORMS } from '@yapped/shared';
import { AUTOPILOT_KINDS, type Channel } from '../channels.js';
import { UserError } from '../http-util.js';
import type { JsonStore } from './store.js';

/**
 * Creator profiles and their destinations.
 *
 * A profile is a publishing identity; a destination is one real account under it. Neither is a show: one
 * show can feed several profiles, and the cohost is the same character wherever a cut is posted.
 *
 * Until the creator sets profiles up by hand, each channel that names an Upload-Post profile is carried
 * over into a profile of its own, recorded as migrated from that channel, with one destination per
 * platform it lists. Those destinations are "unverified": named in the settings, never checked. Only
 * read-only discovery against the real provider may call one connected, and no account id is ever
 * invented for one.
 *
 * A request is routed strictly: a profile that does not exist, or a show with no profile, holds the work.
 * Nothing falls back to main. The one exception is a session recorded before sessions said which show
 * they belong to, which goes to the profile explicitly migrated from the main channel.
 */

const ID = /^[a-z0-9-]{1,40}$/;
const TIME = /^([01]?\d|2[0-3]):[0-5]\d$/;
const SHORTS: ContentKind[] = ['moment', 'whole-game', 'card'];

/** What each platform takes, from Upload-Post's documentation rather than from the account. Discovery replaces it. */
const DOCUMENTED: Record<PublishPlatform, Omit<CapabilitySnapshot, 'observedAt' | 'source'>> = {
  tiktok: { kinds: SHORTS, canBePrivate: true, canSchedule: true, thumbnails: false },
  youtube: { kinds: [...SHORTS, 'episode', 'segment'], canBePrivate: true, canSchedule: true, thumbnails: true },
  instagram: { kinds: SHORTS, canBePrivate: false, canSchedule: true, thumbnails: false },
  facebook: { kinds: SHORTS, canBePrivate: false, canSchedule: true, thumbnails: false },
  x: { kinds: SHORTS, canBePrivate: false, canSchedule: true, thumbnails: false },
  threads: { kinds: SHORTS, canBePrivate: false, canSchedule: true, thumbnails: false },
  linkedin: { kinds: SHORTS, canBePrivate: false, canSchedule: true, thumbnails: false },
  bluesky: { kinds: SHORTS, canBePrivate: false, canSchedule: true, thumbnails: false },
  pinterest: { kinds: SHORTS, canBePrivate: false, canSchedule: true, thumbnails: false },
  reddit: { kinds: SHORTS, canBePrivate: false, canSchedule: true, thumbnails: false },
};

export const documentedCapabilities = (platform: PublishPlatform, at: string): CapabilitySnapshot => ({ ...DOCUMENTED[platform], observedAt: at, source: 'provider-docs' });

export const isPlatform = (value: string): value is PublishPlatform => (PUBLISH_PLATFORMS as readonly string[]).includes(value);

/** Whether a name is an IANA timezone this computer knows. */
export function validTimezone(tz: string | undefined): tz is string {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * The timezone a profile starts in: the one set in the settings (YAPPED_TIMEZONE), else New York. Not this
 * computer's: a laptop that travels, or a test machine, must not move every posting time with it.
 */
export function defaultTimezone(configured?: string): string {
  return validTimezone(configured) ? configured : 'America/New_York';
}

const profilePath = (id: string) => `profiles/${id}.json`;
const destinationPath = (id: string) => `destinations/${id}.json`;

export class Profiles {
  constructor(
    readonly store: JsonStore,
    private now: () => number = Date.now,
  ) {}

  private iso() {
    return new Date(this.now()).toISOString();
  }

  async list(): Promise<CreatorProfile[]> {
    return (await this.store.list<CreatorProfile>('profiles')).records;
  }

  get(id: string): Promise<CreatorProfile | undefined> {
    return ID.test(id) ? this.store.read<CreatorProfile>(profilePath(id)) : Promise.resolve(undefined);
  }

  /** Make or change a profile. Its id never changes; an unknown remit or purpose stays unset. */
  save(input: Partial<CreatorProfile> & { id: string; name: string }): Promise<CreatorProfile> {
    if (!ID.test(input.id)) throw new UserError('A profile id is lowercase letters, digits and dashes.');
    const name = input.name?.trim().slice(0, 60);
    if (!name) throw new UserError('A profile needs a name.');
    return this.store.locked(async () => {
      const existing = await this.store.read<CreatorProfile>(profilePath(input.id));
      const timezone = input.timezone ?? existing?.timezone ?? defaultTimezone();
      if (!validTimezone(timezone)) throw new UserError(`"${timezone}" is not a timezone this computer knows. Use a name like America/New_York.`);
      const policy = { ...defaultPolicy(), ...existing?.policy, ...input.policy };
      const wrong = [...policy.shortTimes, ...policy.longTimes].find((t) => !TIME.test(t));
      if (wrong) throw new UserError(`"${wrong}" is not a time of day. Use the 24-hour form, like 17:00.`);
      const at = this.iso();
      const profile: CreatorProfile = {
        v: 1,
        id: input.id,
        name,
        ...pickDefined({ purpose: input.purpose ?? existing?.purpose, style: input.style ?? existing?.style, preferences: input.preferences ?? existing?.preferences, remit: input.remit ?? existing?.remit }),
        timezone,
        policy: { ...policy, shortTimes: [...new Set(policy.shortTimes)].sort(), longTimes: [...new Set(policy.longTimes)].sort(), autopilot: { ...policy.autopilot, on: policy.autopilot.on === true } },
        channels: [...new Set(input.channels ?? existing?.channels ?? [])],
        ...(existing?.migratedFrom ?? input.migratedFrom ? { migratedFrom: existing?.migratedFrom ?? input.migratedFrom } : {}),
        createdAt: existing?.createdAt ?? at,
        updatedAt: at,
      };
      await this.store.write(profilePath(profile.id), profile);
      return profile;
    });
  }

  async destinations(profileId?: string): Promise<Destination[]> {
    const all = (await this.store.list<Destination>('destinations')).records;
    return profileId === undefined ? all : all.filter((d) => d.profileId === profileId);
  }

  destination(id: string): Promise<Destination | undefined> {
    return /^[a-z0-9-]{1,40}\.[a-z]{1,20}$/.test(id) ? this.store.read<Destination>(destinationPath(id)) : Promise.resolve(undefined);
  }

  /**
   * Set a destination up from the settings: which platform, under which Upload-Post profile. Naming another
   * Upload-Post profile for an existing destination puts a different account behind it, which holds the work
   * bound to the old one.
   */
  saveDestination(input: { profileId: string; platform: PublishPlatform; uploadPostProfile?: string; health?: ConnectionHealth }): Promise<{ destination: Destination; replaced: boolean }> {
    if (!ID.test(input.profileId) || !isPlatform(input.platform)) throw new UserError('That is not a destination.');
    const id = `${input.profileId}.${input.platform}`;
    return this.store.locked(async () => {
      const at = this.iso();
      const existing = await this.store.read<Destination>(destinationPath(id));
      const swapped = !!existing?.uploadPostProfile && !!input.uploadPostProfile && existing.uploadPostProfile !== input.uploadPostProfile;
      // A destination that had no Upload-Post profile and now has one is newly named, not still "unconfigured".
      const named = !!existing && !existing.uploadPostProfile && !!input.uploadPostProfile;
      const destination: Destination = {
        v: 1,
        id,
        profileId: input.profileId,
        platform: input.platform,
        ...pickDefined({ uploadPostProfile: input.uploadPostProfile ?? existing?.uploadPostProfile }),
        // A different Upload-Post profile is a different account: what was known about the old one no longer holds.
        ...(swapped ? {} : pickDefined({ accountId: existing?.accountId, handle: existing?.handle, previousHandles: existing?.previousHandles })),
        health: input.health ?? (swapped || named || !existing ? { state: input.uploadPostProfile ? 'unverified' : 'unconfigured', source: 'config', detail: 'Named in the settings; not yet checked against Upload-Post.' } : existing.health),
        capabilities: existing?.capabilities ?? documentedCapabilities(input.platform, at),
        ...(swapped ? { replaced: { at, previousUploadPostProfile: existing!.uploadPostProfile!, ...(existing!.accountId ? { previousAccountId: existing!.accountId } : {}) } } : existing?.replaced ? { replaced: existing.replaced } : {}),
        updatedAt: at,
      };
      await this.store.write(destinationPath(id), destination);
      return { destination, replaced: swapped };
    });
  }

  /**
   * What discovery saw behind a destination. The same account id under a new handle is a rename: same
   * account, same destination, nothing held. A different account id is a different account.
   */
  observe(id: string, seen: { accountId?: string; handle?: string; health: ConnectionHealth; capabilities?: CapabilitySnapshot }): Promise<{ destination: Destination; replaced: boolean }> {
    return this.store.locked(async () => {
      const existing = await this.store.read<Destination>(destinationPath(id));
      if (!existing) throw new UserError('No such destination.', 404);
      const at = this.iso();
      const ids = !!existing.accountId && !!seen.accountId;
      const handleChanged = !!existing.handle && !!seen.handle && existing.handle !== seen.handle;
      // With both ids, the ids decide. Without them a new handle could be a rename or another account, and
      // nothing can tell which: it is treated as another account, so the work waits for a person.
      const replaced = ids ? existing.accountId !== seen.accountId : handleChanged;
      const renamed = !replaced && handleChanged;
      const destination: Destination = {
        ...existing,
        ...pickDefined({ accountId: seen.accountId ?? existing.accountId, handle: seen.handle ?? existing.handle }),
        ...(renamed ? { previousHandles: [...(existing.previousHandles ?? []), existing.handle!].slice(-10) } : {}),
        ...(replaced ? { replaced: { at, previousAccountId: existing.accountId!, ...(existing.uploadPostProfile ? { previousUploadPostProfile: existing.uploadPostProfile } : {}) }, previousHandles: [] } : {}),
        health: seen.health,
        ...(seen.capabilities ? { capabilities: seen.capabilities } : {}),
        updatedAt: at,
      };
      await this.store.write(destinationPath(id), destination);
      return { destination, replaced };
    });
  }
}

export function defaultPolicy(): CreatorProfile['policy'] {
  return { approval: 'manual', autopilot: { on: false, perDay: 3, kinds: ['moment'] }, shortTimes: [], longTimes: [], visibility: 'public' };
}

function pickDefined<T extends Record<string, unknown>>(values: T): Partial<T> {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/**
 * Carry each channel's posting settings into a profile of its own, and keep the profiles made that way in
 * step with their channel (the Channels screen still edits them). A channel with no Upload-Post profile gets
 * no profile, so its sessions are held rather than sent anywhere. Returns the destinations whose account was
 * replaced, so the work bound to them can be held.
 */
export async function syncChannels(profiles: Profiles, channels: Channel[], timezone?: string): Promise<string[]> {
  const replaced: string[] = [];
  const existing = await profiles.list();
  for (const channel of channels) {
    const upload = channel.posting.profile?.trim();
    const managed = existing.find((p) => p.migratedFrom?.channel === channel.id);
    // A profile already made by hand under that id, or one that already takes this show, is the creator's: leave it.
    if (!managed && existing.some((p) => p.id === channel.id || p.channels.includes(channel.id))) continue;
    const times = channel.posting.times.filter((t) => TIME.test(t));
    const policy = {
      ...defaultPolicy(),
      ...managed?.policy,
      shortTimes: times,
      // Long-video times set in Publishing are the profile's own; otherwise they follow the channel's times.
      longTimes: managed?.policy.longOwn ? managed.policy.longTimes : times,
      // The channel says which kinds its autopilot may post; left unsaid, every Shorts kind that clears the
      // bar (the game kept whole and its parts, great moments). Never an episode: those wait for the creator.
      autopilot: { on: channel.autopost?.on === true, perDay: channel.autopost?.perDay ?? 3, kinds: [...(channel.autopost?.kinds ?? AUTOPILOT_KINDS)] as ContentKind[] },
    };
    const same = managed && JSON.stringify(managed.policy) === JSON.stringify(policy) && managed.name === channel.name;
    // The kinds of game the show plays are the one content preference the settings already hold. Its remit
    // and purpose are the creator's to write: they stay unset rather than guessed.
    const formats = channel.formats?.length && !managed?.preferences ? { preferences: { formats: [...channel.formats] } } : {};
    const profile = same
      ? managed
      : await profiles.save({
          id: managed?.id ?? channel.id,
          name: channel.name,
          timezone: managed?.timezone ?? defaultTimezone(timezone),
          policy,
          ...formats,
          channels: managed?.channels ?? [channel.id],
          migratedFrom: managed?.migratedFrom ?? { channel: channel.id, at: new Date().toISOString() },
        });
    const listed = channel.posting.platforms.filter(isPlatform);
    const have = await profiles.destinations(profile.id);
    if (!upload) {
      // The show has no Upload-Post profile: its profile exists, visibly unconfigured, and posts nowhere.
      for (const platform of listed) {
        const current = have.find((d) => d.platform === platform);
        if (current?.health.state === 'unconfigured') continue;
        await profiles.saveDestination({ profileId: profile.id, platform, health: { state: 'unconfigured', source: 'config', detail: 'The show names no Upload-Post profile, so there is no account to post to.' } });
      }
      for (const gone of have.filter((d) => !listed.includes(d.platform) && d.health.state !== 'unconfigured'))
        await profiles.saveDestination({ profileId: profile.id, platform: gone.platform, health: { state: 'unconfigured', source: 'config', detail: 'No longer listed in the channel settings.' } });
      continue;
    }
    for (const platform of listed) {
      const current = have.find((d) => d.platform === platform);
      if (current && current.uploadPostProfile === upload && current.health.state !== 'unconfigured') continue;
      const health: ConnectionHealth | undefined = current && current.uploadPostProfile === upload ? { state: 'unverified', source: 'config', detail: 'Listed again in the channel settings; not yet checked against Upload-Post.' } : undefined;
      const saved = await profiles.saveDestination({ profileId: profile.id, platform, uploadPostProfile: upload, ...(health ? { health } : {}) });
      if (saved.replaced) replaced.push(saved.destination.id);
    }
    for (const gone of have.filter((d) => !listed.includes(d.platform) && d.health.state !== 'unconfigured'))
      await profiles.saveDestination({ profileId: profile.id, platform: gone.platform, health: { state: 'unconfigured', source: 'config', detail: 'No longer listed in the channel settings.' } });
  }
  return replaced;
}

/**
 * How a profile stands, from its destinations: nothing set up is "unconfigured", and only destinations
 * that read-only discovery found connected make it "connected". Anything signed out or replaced needs a person.
 */
export function profileStanding(destinations: Destination[]): ProfileStanding {
  const live = destinations.filter((d) => d.health.state !== 'unconfigured' && d.uploadPostProfile);
  if (!live.length) return 'unconfigured';
  if (live.some((d) => ['reauth-required', 'disconnected', 'error'].includes(d.health.state))) return 'needs-attention';
  return live.every((d) => d.health.state === 'connected' && d.health.source === 'discovery') ? 'connected' : 'unverified';
}

export type Resolved = { profile: CreatorProfile } | { held: { detail: string; action: string } };

/**
 * Which profile a request publishes to. A named profile must exist; otherwise the session's show must be
 * taken by a profile. Nothing unknown or missing is routed to main.
 */
export async function resolveProfile(profiles: Profiles, ask: { profileId?: string; channel?: string; legacySession?: boolean }): Promise<Resolved> {
  if (ask.profileId !== undefined) {
    const profile = await profiles.get(ask.profileId);
    return profile ? { profile } : { held: { detail: `There is no publishing profile called "${ask.profileId}".`, action: 'Set that profile up, or pick one that exists.' } };
  }
  const all = await profiles.list();
  if (ask.channel) {
    const profile = all.find((p) => p.channels.includes(ask.channel!));
    return profile ? { profile } : { held: { detail: `The show "${ask.channel}" has no publishing profile, so it is not posted anywhere.`, action: 'Give that show an Upload-Post profile, or pick a profile for this post.' } };
  }
  if (ask.legacySession) {
    // Recorded before sessions named their show: these were always main's, and main was migrated on purpose.
    const profile = all.find((p) => p.migratedFrom?.channel === 'main');
    if (profile) return { profile };
  }
  return { held: { detail: 'This post names no publishing profile.', action: 'Pick the profile it should go to.' } };
}
