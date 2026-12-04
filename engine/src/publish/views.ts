import type {
  ContentKind,
  CreatorProfile,
  Destination,
  DestinationView,
  OutboxItem,
  OutboxRow,
  OutboxState,
  ProfileView,
  ReviewCard,
  ReviewIssue,
  ReviewTarget,
} from '@yapped/shared';
import { profileStanding } from './profiles.js';
import { nextSlotIn } from './slots.js';

/**
 * What the Publishing tab shows, built from the records alone (no network, no clock but the one given).
 *
 * Every label here errs towards saying what is not known. A destination only reads as connected when
 * read-only discovery against the real provider said so; one named in the settings and never checked
 * says "not checked", and one with nothing set up says "not connected". Nothing is shown as fine by default.
 */

const HEALTH: Record<Destination['health']['state'], string> = {
  unconfigured: 'Not connected: no Upload-Post profile is set up for it.',
  unverified: 'Unknown: named in the settings, never checked against Upload-Post.',
  connected: 'Connected (checked against Upload-Post).',
  'reauth-required': 'Needs signing in again on Upload-Post.',
  disconnected: 'Not connected: Upload-Post no longer has this account.',
  error: 'Unknown: the last check failed.',
};

export function destinationView(d: Destination): DestinationView {
  const trusted = d.health.state === 'connected' && d.health.source === 'discovery';
  const label = d.health.state === 'connected' && !trusted ? 'Unknown: marked connected, but not by a check against Upload-Post.' : HEALTH[d.health.state];
  return {
    id: d.id,
    platform: d.platform,
    ...(d.uploadPostProfile ? { uploadPostProfile: d.uploadPostProfile } : {}),
    ...(d.handle ? { handle: d.handle } : {}),
    ...(d.accountId ? { accountId: d.accountId } : {}),
    health: d.health,
    healthLabel: label + (d.health.checkedAt ? ` (checked ${d.health.checkedAt})` : ''),
    trusted,
    ...(d.replaced ? { replaced: d.replaced } : {}),
  };
}

const STANDING: Record<ProfileView['standing'], string> = {
  unconfigured: 'Not connected: nothing to post to.',
  unverified: 'Unknown: its accounts have not been checked against Upload-Post.',
  connected: 'Connected: every account checked against Upload-Post.',
  'needs-attention': 'Needs attention: an account is signed out or gone.',
};

export function profileView(p: CreatorProfile, destinations: Destination[]): ProfileView {
  const standing = profileStanding(destinations);
  return {
    id: p.id,
    name: p.name,
    timezone: p.timezone,
    standing,
    standingLabel: STANDING[standing],
    channels: p.channels,
    approval: p.policy.approval,
    autopilotOn: p.policy.autopilot.on,
    visibility: p.policy.visibility,
    destinations: destinations.sort((a, b) => a.platform.localeCompare(b.platform)).map(destinationView),
  };
}

const LOCAL: OutboxState[] = ['draft', 'ready', 'submitting'];
const PROVIDER: OutboxState[] = ['remotely-scheduled', 'processing', 'cancel-requested'];

export function whereOf(item: OutboxItem): OutboxRow['where'] {
  if (item.state === 'outcome-unknown') return 'unknown';
  if (PROVIDER.includes(item.state) || (item.state === 'blocked' && item.hold?.remoteJobId)) return 'provider';
  if (LOCAL.includes(item.state) || item.state === 'blocked') return 'local';
  return 'done';
}

export function outboxRow(item: OutboxItem): OutboxRow {
  const { plan } = item;
  const detail = item.failure?.error ?? item.unknown?.detail;
  return {
    id: plan.id,
    key: plan.key,
    title: plan.title,
    profileId: plan.profileId,
    platform: plan.platform,
    ...(plan.destinationId ? { destinationId: plan.destinationId } : {}),
    ...(item.binding?.uploadPostProfile ? { uploadPostProfile: item.binding.uploadPostProfile } : {}),
    ...(item.binding?.handle ? { handle: item.binding.handle } : {}),
    state: item.state,
    where: whereOf(item),
    ...(plan.scheduledAt ? { scheduledAt: plan.scheduledAt } : {}),
    timezone: plan.timezone,
    ...(plan.localTime ? { localTime: plan.localTime } : {}),
    ...(plan.test ? { test: true } : {}),
    ...(plan.auto ? { auto: true } : {}),
    ...(item.state === 'blocked' && item.hold ? { hold: { reason: item.hold.reason, detail: item.hold.detail, action: item.hold.action } } : {}),
    ...(detail ? { detail } : {}),
    ...(item.published?.url ? { url: item.published.url } : {}),
    updatedAt: item.updatedAt,
  };
}

/** States in which a post still has its time: waiting here, being sent, or held by Upload-Post. */
const HOLDS_A_TIME: OutboxState[] = ['ready', 'submitting', 'processing', 'remotely-scheduled', 'cancel-requested'];

export function takenTimes(items: OutboxItem[], profileId: string, exceptKey?: string): string[] {
  return items
    .filter((i) => i.plan.profileId === profileId && i.plan.key !== exceptKey && i.plan.scheduledAt && (HOLDS_A_TIME.includes(i.state) || (i.state === 'blocked' && i.hold?.remoteJobId)))
    .map((i) => i.plan.scheduledAt!);
}

/** Platform limits on the words, from the platforms' own published limits. */
const LIMITS = { youtubeTitle: 100, caption: { tiktok: 2200, instagram: 2200, facebook: 5000, youtube: 5000 } as Record<string, number> };

export interface CardInput {
  short: { sessionId: string; id: string; title: string; channel?: string; layout: string; bytes: number; madeAt: string; url?: string; whole?: boolean; belowBar?: boolean; why?: string };
  /** The profile the session's show resolves to, or why there is none. */
  route: { profile: CreatorProfile; destinations: Destination[] } | { held: string };
  items: OutboxItem[];
  /** Words the Short was last approved with, if any. */
  captions?: { caption: string; youtubeTitle: string; youtubeDescription: string };
  apiKey: boolean;
  now: number;
}

/**
 * One review card: the Short, the exact rendered version, and for each destination it could go to, the
 * account, visibility and intended time it would actually be sent with, and what stands in the way.
 */
export function reviewCard(input: CardInput): ReviewCard {
  const { short, route, now } = input;
  const key = `${short.sessionId}/${short.id}`;
  const kind: ContentKind = short.whole ? 'whole-game' : 'moment';
  const captions = input.captions ?? { caption: '', youtubeTitle: '', youtubeDescription: '' };
  const issues: ReviewIssue[] = [];
  const mine = input.items.filter((i) => i.plan.key === key);
  if (!input.apiKey) issues.push({ kind: 'technical', blocking: true, text: 'Posting is not set up: there is no Upload-Post API key.' });
  if (!captions.caption.trim()) issues.push({ kind: 'editorial', blocking: true, text: 'No caption yet.' });
  if (!captions.youtubeTitle.trim()) issues.push({ kind: 'editorial', blocking: true, text: 'No title yet.' });
  if (captions.youtubeTitle.length > LIMITS.youtubeTitle) issues.push({ kind: 'editorial', blocking: false, text: `The title is ${captions.youtubeTitle.length} characters; YouTube cuts it at ${LIMITS.youtubeTitle}.` });
  if (short.belowBar) issues.push({ kind: 'editorial', blocking: false, text: `The picker ranked it below its bar${short.why ? `: ${short.why}` : '.'}` });
  const card: ReviewCard = {
    key,
    sessionId: short.sessionId,
    editId: short.id,
    title: short.title,
    ...(short.channel ? { channel: short.channel } : {}),
    kind,
    rendered: { layout: short.layout, bytes: short.bytes, madeAt: short.madeAt, ...(short.url ? { url: short.url } : {}) },
    captions,
    targets: [],
    issues,
  };
  if ('held' in route) {
    issues.push({ kind: 'technical', blocking: true, text: route.held });
    return card;
  }
  const { profile } = route;
  card.profileId = profile.id;
  const slot = nextSlotIn(profile.policy.shortTimes, takenTimes(input.items, profile.id, key), profile.timezone, now);
  if (!route.destinations.length) issues.push({ kind: 'technical', blocking: true, text: `"${profile.name}" has no destinations.` });
  for (const d of route.destinations) {
    const here = mine.filter((i) => i.plan.platform === d.platform && i.plan.profileId === profile.id);
    const live = here.find((i) => i.state !== 'cancelled' && i.state !== 'failed' && !(i.state === 'blocked' && !i.hold?.remoteJobId));
    const why = (text: string, blocking = true) => issues.push({ kind: 'technical', blocking, destinationId: d.id, text: `${d.platform}: ${text}` });
    let blocked = false;
    if (live) {
      blocked = true;
      why(live.state === 'published' ? 'already posted.' : `already on its way (${live.state}).`);
    }
    if (d.health.state === 'unconfigured' || !d.uploadPostProfile) {
      blocked = true;
      why('not connected: no Upload-Post profile is set up for it.');
    } else if (d.health.state === 'reauth-required' || d.health.state === 'disconnected') {
      blocked = true;
      why(d.health.state === 'reauth-required' ? 'the account needs signing in again on Upload-Post.' : 'Upload-Post no longer has this account.');
    } else if (d.health.state === 'unverified' || d.health.state === 'error' || d.health.source !== 'discovery') why('the account has not been checked against Upload-Post, so which account it is is unknown.', false);
    if (d.replaced) why(`a different account took this destination's place on ${d.replaced.at}; check it is the one you mean.`, false);
    if (d.capabilities && !d.capabilities.kinds.includes(kind)) {
      blocked = true;
      why(`does not take ${kind === 'whole-game' ? 'whole-game cuts' : `${kind}s`}.`);
    }
    const target: ReviewTarget = {
      destinationId: d.id,
      profileId: profile.id,
      platform: d.platform,
      ...(d.uploadPostProfile ? { uploadPostProfile: d.uploadPostProfile } : {}),
      ...(d.handle ? { handle: d.handle } : {}),
      health: d.health.state,
      visibility: profile.policy.visibility,
      ...(slot ? { intendedAt: slot.at.toISOString(), localTime: slot.local } : {}),
      timezone: profile.timezone,
      ...(live ? { existing: live.state } : {}),
      // Missing words do not make a destination unapprovable: the creator writes them on the card, and the
      // approval itself refuses a Short without a caption and a title.
      approvable: !blocked && input.apiKey && !issues.some((i) => i.blocking && !i.destinationId && i.kind === 'technical'),
    };
    card.targets.push(target);
  }
  if (!slot && profile.policy.shortTimes.length === 0) issues.push({ kind: 'technical', blocking: false, text: `"${profile.name}" has no posting times, so an approval goes out straight away.` });
  return card;
}
