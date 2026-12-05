import type { Destination, OutboxItem, OutboxState, PublishPlatform } from '@yapped/shared';

/**
 * Which account a post goes to, as one identity: the profile and platform it was approved under, and the
 * account behind it (the platform's own account id when discovery found one, else the Upload-Post profile
 * it is connected under, which holds one account per platform).
 *
 * Every "is this the same post again?" decision is made by account, not by platform: the same video may go
 * to two different YouTube accounts through two profiles, and must never go twice to one account, even when
 * two profiles are both bound to it.
 */

export interface Target {
  profileId: string;
  platform: PublishPlatform;
  destinationId?: string;
  uploadPostProfile?: string;
  accountId?: string;
}

export const targetOfDestination = (d: Destination): Target => ({
  profileId: d.profileId,
  platform: d.platform,
  destinationId: d.id,
  ...(d.uploadPostProfile ? { uploadPostProfile: d.uploadPostProfile } : {}),
  ...(d.accountId ? { accountId: d.accountId } : {}),
});

/** The account an outbox item was bound to (or, with no binding, the destination it was planned for). */
export const targetOfItem = (i: OutboxItem): Target => ({
  profileId: i.binding?.profileId ?? i.plan.profileId,
  platform: i.binding?.platform ?? i.plan.platform,
  ...((i.binding?.destinationId ?? i.plan.destinationId) ? { destinationId: i.binding?.destinationId ?? i.plan.destinationId } : {}),
  ...(i.binding?.uploadPostProfile ? { uploadPostProfile: i.binding.uploadPostProfile } : {}),
  ...(i.binding?.accountId ? { accountId: i.binding.accountId } : {}),
});

/** The destination a target stands for: `<profile>.<platform>`. */
export const destinationKey = (t: Target) => t.destinationId ?? `${t.profileId}.${t.platform}`;

const PLATFORM_NAMES: Record<PublishPlatform, string> = {
  tiktok: 'TikTok',
  youtube: 'YouTube',
  instagram: 'Instagram',
  facebook: 'Facebook',
  x: 'X',
  threads: 'Threads',
  linkedin: 'LinkedIn',
  bluesky: 'Bluesky',
  pinterest: 'Pinterest',
  reddit: 'Reddit',
};

/** A platform as people write it: "YouTube", not "youtube". */
export const platformName = (p: string) => PLATFORM_NAMES[p as PublishPlatform] ?? p;

/** A destination's profile in plain words, for notes and errors: `the "Main" profile`, by its name when it is known. */
export const profileName = (t: Target, names?: Map<string, string>) => `the "${names?.get(t.profileId) ?? t.profileId}" profile`;

/** A destination in plain words: `the "Main" profile on YouTube`. */
export const destinationName = (t: Target, names?: Map<string, string>) => `${profileName(t, names)} on ${platformName(t.platform)}`;

/**
 * Whether two targets reach the same account. Account ids decide when both are known; else the same
 * Upload-Post profile on the same platform is the same account (two ids that differ are two accounts even
 * under one Upload-Post profile name, after a replacement). With neither known, only the same destination is
 * the same account: nothing is guessed across profiles.
 */
export function sameAccount(a: Target, b: Target): boolean {
  if (a.platform !== b.platform) return false;
  if (a.accountId && b.accountId) return a.accountId === b.accountId;
  if (a.uploadPostProfile && b.uploadPostProfile) return a.uploadPostProfile === b.uploadPostProfile;
  return destinationKey(a) === destinationKey(b);
}

/** States in which an item is out, or may still go out: another approval to the same account would post twice. */
export const LIVE: OutboxState[] = ['draft', 'ready', 'submitting', 'processing', 'remotely-scheduled', 'outcome-unknown', 'cancel-requested', 'published'];

/** Whether an item is out or on its way (a hold the provider still has a job for counts). */
export const liveItem = (i: OutboxItem) => LIVE.includes(i.state) || (i.state === 'blocked' && !!i.hold?.remoteJobId);

/**
 * Another live item for the same video on the same account, if there is one: what would make sending
 * this one a duplicate. A private test that went out does not stand in for the real post, and the item
 * itself is left out.
 */
export function duplicateOf(item: OutboxItem, all: OutboxItem[]): OutboxItem | undefined {
  const mine = targetOfItem(item);
  return all.find((o) => o.plan.id !== item.plan.id && o.plan.key === item.plan.key && liveItem(o) && !(o.plan.test && !item.plan.test) && sameAccount(targetOfItem(o), mine));
}

/** Groups of destinations that reach the same account: each destination with the others it shares one with. */
export function sharedAccounts(destinations: Destination[]): Map<string, string[]> {
  const live = destinations.filter((d) => d.uploadPostProfile && d.health.state !== 'unconfigured');
  const out = new Map<string, string[]>();
  for (const d of live) {
    const others = live.filter((o) => o.id !== d.id && o.profileId !== d.profileId && sameAccount(targetOfDestination(o), targetOfDestination(d))).map((o) => o.id);
    if (others.length) out.set(d.id, others.sort());
  }
  return out;
}
