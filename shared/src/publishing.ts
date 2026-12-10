/**
 * Publishing records: shared by the engine and the studio.
 *
 * Four things that used to be one setting are kept apart here. A creator profile is one of the creator's
 * publishing identities: what it is for, how it looks, when it posts and in which timezone. A destination
 * is one real platform account under a profile, reached through one Upload-Post profile. A media asset is
 * one exact rendered file, fingerprinted. A publication plan says which asset, with which words, goes to
 * which destination, when, and who approved exactly that revision.
 *
 * The outbox holds one item per destination, so one platform's trouble never decides another's. Its
 * states are this computer's own, not the provider's names: an accepted request is not a published post,
 * and an answer nobody could read is "outcome unknown", which is never success and never failure.
 *
 * Everything here is data: the engine owns the behaviour.
 */

/** The platforms Upload-Post can reach. A destination says which one it is; what it can take is in its capability snapshot. */
export type PublishPlatform = 'tiktok' | 'youtube' | 'instagram' | 'facebook' | 'x' | 'threads' | 'linkedin' | 'bluesky' | 'pinterest' | 'reddit';

export const PUBLISH_PLATFORMS: readonly PublishPlatform[] = ['tiktok', 'youtube', 'instagram', 'facebook', 'x', 'threads', 'linkedin', 'bluesky', 'pinterest', 'reddit'];

/** What a piece of media is, for routing and for which policy covers it. Shorts and long videos are kept apart. */
export type ContentKind =
  /** One moment cut out of a session. */
  | 'moment'
  /** A whole game cut down to one Short. */
  | 'whole-game'
  /** A title-card Short. */
  | 'card'
  /** A session's full-length episode. */
  | 'episode'
  /** A longer standalone segment of a show. */
  | 'segment';

export type Visibility = 'public' | 'private' | 'unlisted';

// ---------- Profiles and destinations ----------

/** How a profile's work is approved and when it goes out. */
export interface PostingPolicy {
  /** Each item by hand, a batch at once, or by an explicitly enabled rule. */
  approval: 'manual' | 'batch' | 'rules';
  /** Rules-based posting. Never switched on by the application itself. */
  autopilot: { on: boolean; perDay: number; kinds: ContentKind[] };
  /** Times of day for Shorts, "HH:MM", read in the profile's timezone. */
  shortTimes: string[];
  /** Times of day for long videos, kept apart from the Shorts times. */
  longTimes: string[];
  /**
   * The long-video times were set for this profile in Publishing, so the channel's own times no longer
   * overwrite them. Unset: they follow the channel's posting times, as they always did.
   */
  longOwn?: boolean;
  visibility: Visibility;
}

export interface CreatorProfile {
  v: 1;
  /** Stable id: lowercase letters, digits and dashes. Never changes once made. */
  id: string;
  name: string;
  /** What this identity is for, in the creator's words. Unset until the creator says. */
  purpose?: string;
  style?: { visual?: string; captions?: string };
  /** IANA timezone the posting times are read in, like "America/New_York". */
  timezone: string;
  policy: PostingPolicy;
  preferences?: { formats?: string[]; avoid?: string[]; notes?: string };
  /** The kind of content that belongs here. Unset when unknown: nothing guesses it. */
  remit?: string;
  /** The shows (channels) whose sessions this profile publishes when a request names no profile. */
  channels: string[];
  /** Made from an existing channel's posting settings, and when. Only such a profile takes sessions recorded before profiles existed. */
  migratedFrom?: { channel: string; at: string };
  createdAt: string;
  updatedAt: string;
}

export type ConnectionState =
  /** Nothing is set up for it. */
  | 'unconfigured'
  /** Named in the settings but never checked against the provider. */
  | 'unverified'
  /** Read-only discovery against the real provider found the account connected. */
  | 'connected'
  /** The provider says the account needs signing in again. */
  | 'reauth-required'
  /** The provider no longer lists the account. */
  | 'disconnected'
  /** Discovery itself failed; nothing is known. */
  | 'error';

export interface ConnectionHealth {
  state: ConnectionState;
  /** Where the state came from. Only discovery against the real provider may say connected; a fixture never does. */
  source: 'config' | 'discovery' | 'fixture';
  checkedAt?: string;
  detail?: string;
}

/** What a destination can take, as last observed, and from where. */
export interface CapabilitySnapshot {
  observedAt: string;
  source: 'provider-docs' | 'discovery' | 'config';
  kinds: ContentKind[];
  maxDurationSec?: number;
  /** Whether a post can be kept to the account owner's eyes, for a private test. */
  canBePrivate: boolean;
  canSchedule: boolean;
  thumbnails: boolean;
}

export interface Destination {
  v: 1;
  /** `<profileId>.<platform>` */
  id: string;
  profileId: string;
  platform: PublishPlatform;
  /** The Upload-Post profile (its "user" field) the account is connected under. */
  uploadPostProfile?: string;
  /** The platform's own opaque account id. Unset until discovery confirms it: never invented. */
  accountId?: string;
  /** The public handle, for showing. A rename keeps the same account id and the same destination. */
  handle?: string;
  previousHandles?: string[];
  health: ConnectionHealth;
  capabilities?: CapabilitySnapshot;
  /** A different account (another account id, or another Upload-Post profile) took this destination's place. Work bound before then is held. */
  replaced?: { at: string; previousAccountId?: string; previousUploadPostProfile?: string };
  updatedAt: string;
}

// ---------- Media ----------

export interface MediaAsset {
  v: 1;
  /** `ma-` and the start of the content hash: the same bytes are the same asset. */
  id: string;
  source: { sessionId: string; editId: string; showId?: string; segmentId?: string };
  /** The exact rendered file: its layout, its path inside the projects folder, and when it was written. */
  revision: { layout: string; path: string; mtime: string };
  sha256: string;
  bytes: number;
  width?: number;
  height?: number;
  durationSec?: number;
  /** The audio track. Null when the file has none; unset when nobody looked. */
  audio?: { codec: string; sampleRate?: number; channels?: number } | null;
  kind: ContentKind;
  lineage: { copyOf?: string; previous?: string; spans?: { startSec: number; endSec: number }[] };
  createdAt: string;
}

// ---------- Plans and the outbox ----------

/** The words that go with a post. Changing any of them is a new metadata revision. */
export interface PublicationMetadata {
  /** YouTube's title, and Facebook's. */
  title: string;
  /** The TikTok and Instagram caption, hashtags included. */
  caption: string;
  description: string;
  /** Platform settings that change what is sent, like TikTok's privacy level. */
  extras?: Record<string, string>;
}

/** Who approved exactly which asset and words. A rule's approval names the rule. */
export interface ApprovalRef {
  by: 'creator' | 'batch' | 'rule' | 'legacy';
  ruleId?: string;
  /** The exact version of the rule that covered it: a rule changed later never stretches back over what it approved. */
  ruleRevision?: string;
  at: string;
  /** Null for a record from before fingerprints were kept. */
  assetSha256: string | null;
  metadataRevision: string;
}

/** The account a plan is bound to, written before anything is sent. */
export interface AccountBinding {
  profileId: string;
  platform: PublishPlatform;
  destinationId?: string;
  uploadPostProfile?: string;
  accountId?: string;
  handle?: string;
  /** Chosen for a new request, or carried over from a record that never said which account it used (unknown until reconciled). */
  origin: 'request' | 'legacy-unknown';
  boundAt: string;
}

/** One asset, with one revision of its words, to one destination. Immutable once written. */
export interface PublicationPlan {
  v: 1;
  /** The intent's id; its outbox item has the same id. */
  id: string;
  /** The Short or episode it belongs to, `<session>/<edit>` or `<session>/episode`, as posts were always keyed. */
  key: string;
  /** The Short's working title, for lists. */
  title: string;
  /** The show (channel) the session was recorded for. */
  channel?: string;
  profileId: string;
  platform: PublishPlatform;
  destinationId?: string;
  asset: { id: string; sha256: string | null; bytes?: number; path?: string; kind: ContentKind; thumbnail?: string };
  metadata: PublicationMetadata;
  metadataRevision: string;
  visibility: Visibility;
  /** When it should go out, UTC; unset for straight away. */
  scheduledAt?: string;
  /** The timezone the time was chosen in, and how the clock read there. */
  timezone: string;
  localTime?: string;
  approval: ApprovalRef;
  /** A deliberate repeat of the same asset, words and destination: 0 for the first. */
  repeat: number;
  /** A private post made to check that posting works. */
  test?: boolean;
  /** Sent by a rule (autopilot), not by the creator's tap. */
  auto?: boolean;
  origin: 'new' | 'legacy';
  createdAt: string;
}

/**
 * The ids one submission of a plan goes out with, written before the request is sent. A plan gets a new
 * submission only after the provider definitely refused or failed the last one; an unknown outcome never
 * earns fresh ids.
 */
export interface SubmissionIds {
  n: number;
  idempotencyKey: string;
  /** Our request id. Null on a migrated record that never kept one. */
  clientRequestId: string | null;
  externalId: string;
  /** When a request with these ids could first have reached the provider: its idempotency window counts from here. */
  firstSentAt?: string;
  writtenAt: string;
}

export type AttemptOutcome =
  | 'pending'
  | 'accepted'
  | 'scheduled'
  | 'published'
  | 'failed'
  | 'auth'
  | 'refused'
  | 'rate-limited'
  | 'server-error'
  | 'transport-error'
  | 'empty'
  | 'cancelled'
  | 'not-found';

/** One HTTP exchange that sent a plan or cancelled it. */
export interface SubmissionAttempt {
  /** The submission it belongs to. */
  n: number;
  kind: 'upload' | 'cancel';
  idempotencyKey: string;
  clientRequestId: string | null;
  startedAt: string;
  finishedAt?: string;
  httpStatus?: number;
  providerJobId?: string;
  providerRequestId?: string;
  /** The reply with anything secret left out. */
  receipt?: Record<string, unknown>;
  outcome: AttemptOutcome;
  error?: string;
}

/** Evidence that a post is out. */
export interface PublishedPost {
  intentId: string;
  platform: PublishPlatform;
  destinationId?: string;
  accountId?: string;
  handle?: string;
  platformPostId?: string;
  url?: string;
  /** When the platform says it went out, if it says. */
  publishedAt?: string;
  /** When this computer saw the evidence. */
  observedAt: string;
  evidence: 'upload-reply' | 'status' | 'history' | 'legacy';
}

/** A number that was measured, or why there is none. A measured zero is a zero; nothing else is. */
export type MetricState = 'measured' | 'not-reported' | 'unsupported' | 'stale' | 'fetch-failed';

export interface MetricSnapshot {
  intentId: string;
  platform: PublishPlatform;
  destinationId?: string;
  accountId?: string;
  /** The platform's own name for it. */
  metric: string;
  /** What it counts, in plain words. Platforms count differently, so numbers of different meanings are never added up. */
  meaning: string;
  /** A number only when measured. */
  value: number | null;
  state: MetricState;
  source: string;
  observedAt: string;
  /** Roughly how long after publication it was read, for comparing like with like. */
  window?: '24h' | '72h' | '7d' | 'other';
  ageHours?: number;
  detail?: string;
}

/** The outbox's own states for one destination. */
export type OutboxState =
  | 'draft'
  | 'ready'
  | 'submitting'
  | 'remotely-scheduled'
  | 'processing'
  | 'published'
  | 'blocked'
  | 'failed'
  | 'outcome-unknown'
  | 'cancel-requested'
  | 'cancelled';

export type HoldReason =
  /** The request named a profile that does not exist, or none at all. */
  | 'unknown-profile'
  /** The profile has no destination on that platform. */
  | 'no-destination'
  /** A different account now sits behind the destination. */
  | 'account-changed'
  /** The file changed after it was approved. */
  | 'media-changed'
  /** The provider refused the API key. */
  | 'auth'
  /** The provider refused this destination for a reason a retry will not fix. */
  | 'refused'
  /** Posting is not set up (no API key). */
  | 'unconfigured'
  /** Its time passed before it could be handed over. */
  | 'missed-schedule'
  /** Discovery found the account signed out, or no longer connected under its Upload-Post profile. */
  | 'disconnected'
  /** A rule (autopilot) asked to post something its policy does not cover. */
  | 'policy';

export interface OutboxItem {
  v: 1;
  plan: PublicationPlan;
  binding?: AccountBinding;
  submission?: SubmissionIds;
  state: OutboxState;
  /** Goes up by one with every change. */
  rev: number;
  /** Who is sending it right now, and until when that claim holds. */
  claim?: { owner: string; pid: number; at: string; until: string };
  provider?: { jobId?: string; requestId?: string; requestIdOrigin?: 'provider' | 'unknown' };
  attempts: SubmissionAttempt[];
  published?: PublishedPost;
  hold?: { reason: HoldReason; detail: string; action: string; since: string; remoteJobId?: string };
  failure?: { error: string; definite: boolean; at: string };
  unknown?: { since: string; detail: string };
  /** When a cancel was first asked for. A plan someone tried to cancel is never sent again by itself. */
  cancelAskedAt?: string;
  nextAttemptAt?: string;
  nextCheckAt?: string;
  checks: number;
  history: { at: string; from: OutboxState | null; to: OutboxState; why: string }[];
  createdAt: string;
  updatedAt: string;
}

/** The switches over the whole outbox. */
export interface DispatchControl {
  v: 1;
  /** Nothing new is sent while paused. Work already handed to the provider is not stopped by this. */
  paused: boolean;
  pausedAt?: string;
  /**
   * The provider refused the API key: nothing is sent or asked until someone looks. keyTag is a short hash
   * of the refused key (never the key), so a different key in .env lifts the block by itself.
   */
  authBlocked?: { at: string; detail: string; keyTag?: string };
  /** The provider asked for a pause (rate limit): no request before this time. */
  notBefore?: string;
  migrations: Record<string, { at: string; detail: string }>;
}

/** What the outbox is doing, for the studio: what is still here, and what the provider now owns. */
export interface OutboxSummary {
  paused: boolean;
  authBlocked?: { at: string; detail: string };
  notBefore?: string;
  /** Still on this computer: not yet handed over. */
  local: number;
  /** Handed to the provider and still able to go out: a local pause does not stop these. */
  remote: { id: string; key: string; platform: PublishPlatform; profileId: string; scheduledAt?: string; jobId?: string; state: OutboxState }[];
  unknown: number;
  blocked: number;
  failed: number;
  published: number;
  corrupt: string[];
}

/**
 * What stopping does and does not stop. A local pause keeps this computer from sending anything new; it
 * cannot stop what Upload-Post already holds. Those are only stopped by cancelling them there.
 */
export interface StopState {
  paused: boolean;
  /** Plain words for the studio. Never says everything is stopped while Upload-Post still holds work. */
  label: string;
  /** Waiting on this computer, not sent while paused. */
  local: number;
  /** Held by Upload-Post: a pause does not stop these. */
  remote: number;
  /** Sent, with no answer yet: they may already be with Upload-Post. */
  unknown: number;
  /** Of those Upload-Post holds, the ones a cancel can still reach (a schedule not yet due). The rest still post. */
  cancellable: number;
  /** Upload-Post refused the API key: nothing is sent, whether paused or not. */
  authBlocked?: { at: string; detail: string };
  /** Upload-Post asked to wait: nothing is sent before then. */
  notBefore?: string;
  everythingStopped: boolean;
}

/** How a profile stands, for showing: a profile with nothing connected says so. */
export type ProfileStanding = 'unconfigured' | 'unverified' | 'connected' | 'needs-attention';

/** One platform account read-only discovery saw under an Upload-Post profile. Nothing secret is kept. */
export interface DiscoveredAccount {
  uploadPostProfile: string;
  platform: PublishPlatform;
  /** The platform's own account id, when the provider gave one. */
  accountId?: string;
  handle?: string;
  displayName?: string;
  state: 'connected' | 'reauth-required' | 'disconnected';
}

/** What one discovery run found, and what it changed (or would change). */
export interface DiscoveryReport {
  at: string;
  ok: boolean;
  error?: string;
  /** Upload-Post profiles the account has, by name. */
  uploadPostProfiles: string[];
  accounts: DiscoveredAccount[];
  destinations: {
    id: string;
    profileId: string;
    platform: PublishPlatform;
    uploadPostProfile?: string;
    before: ConnectionState;
    after: ConnectionState;
    accountId?: string;
    handle?: string;
    change: 'none' | 'connected' | 'renamed' | 'replaced' | 'disconnected' | 'reauth-required' | 'not-found';
    detail: string;
    /** Work held because a different account now sits behind it. */
    held: string[];
  }[];
  /** Upload-Post profiles no creator profile names yet. */
  unclaimed: string[];
  /** Whether the findings were written into the local records. Discovery never writes to Upload-Post. */
  recorded: boolean;
}

// ---------- What the Publishing tab shows ----------

/** One destination as the Publishing tab shows it: its account and how far it can be trusted. */
export interface DestinationView {
  id: string;
  platform: PublishPlatform;
  uploadPostProfile?: string;
  handle?: string;
  accountId?: string;
  health: ConnectionHealth;
  /** Plain words for the health: "unknown" and "not connected" are said, never shown as fine. */
  healthLabel: string;
  /** Only true when read-only discovery against the real provider found it connected. */
  trusted: boolean;
  replaced?: Destination['replaced'];
  /** Other destinations (of other profiles) that reach this same account: posting through both would post twice. */
  sameAccountAs?: string[];
}

export interface ProfileView {
  id: string;
  name: string;
  timezone: string;
  standing: ProfileStanding;
  standingLabel: string;
  channels: string[];
  approval: PostingPolicy['approval'];
  autopilotOn: boolean;
  visibility: Visibility;
  /** Posting times for Shorts and for long videos, read in the profile's timezone. */
  shortTimes?: string[];
  longTimes?: string[];
  destinations: DestinationView[];
}

/** Something about a card that a person should know before approving it. */
export interface ReviewIssue {
  kind: 'technical' | 'editorial';
  /** A blocking issue stops that destination from being approved. */
  blocking: boolean;
  destinationId?: string;
  text: string;
}

/** One destination a Short could be approved to, with everything that would go out. */
export interface ReviewTarget {
  destinationId: string;
  profileId: string;
  /** The profile's name, for showing. */
  profileName?: string;
  /** A profile other than the one the session's show publishes to: offered for sending the same cut to a second account. */
  other?: boolean;
  platform: PublishPlatform;
  /** The account it would actually go to. */
  uploadPostProfile?: string;
  handle?: string;
  health: ConnectionState;
  visibility: Visibility;
  /** When it would go out: UTC, the profile's timezone and the clock there. Unset means straight away (no posting times). */
  intendedAt?: string;
  timezone: string;
  localTime?: string;
  /** Already posted, on its way, or held there: the state of its outbox item. */
  existing?: OutboxState;
  /** When the account behind it already has (or is getting) this video through another destination: that destination's id. */
  sameAccountAs?: string;
  approvable: boolean;
}

/**
 * Which part of the review a card belongs to. Shorts the editor picked (and Joel's trims of them), edits
 * cut by hand, full episodes and long-form segment videos are each reviewed in a section of their own.
 */
export type ReviewSection = 'shorts' | 'manual' | 'episodes' | 'segments';

/**
 * Editorial approval: Joel says the cut is good. It names the exact rendered file it was given for (path,
 * size, time written), so a cut rendered again needs approving again. It sends nothing. Publication
 * authorization is separate: approving destinations and a time in the outbox, which only an editorially
 * approved cut can get from the Publishing and Review tabs.
 */
export interface EditorialRecord {
  v: 1;
  key: string;
  sessionId: string;
  editId: string;
  section: ReviewSection;
  state: 'approved' | 'withdrawn';
  /** Only the creator gives editorial approval: no rule, autopilot or batch does. */
  by: 'creator';
  /** Where the creator gave it: the review, or the phone's one-tap Post (which is both at once). */
  via: 'review' | 'post';
  revision: { path: string; bytes: number; mtime: string };
  at: string;
  note?: string;
}

/** How a card stands editorially. stale: approved, but the file was rendered again since. */
export type EditorialState = 'waiting' | 'approved' | 'stale';

export interface ReviewCard {
  key: string;
  sessionId: string;
  editId: string;
  title: string;
  channel?: string;
  kind: ContentKind;
  /** Which section of the review it is in. */
  section: ReviewSection;
  /** Editorial approval of this exact render: the first of the two separate steps. */
  editorial: { state: EditorialState; at?: string };
  /** Set when the camera was off for most of it: why. Such a cut is never approved or sent by a rule. */
  cameraOff?: string;
  /** The rendered version that would be sent. */
  rendered: { layout: string; bytes: number; madeAt: string; url?: string };
  /**
   * The words last used for it, if it was ever approved; otherwise, for a Short, the words drafted for it when
   * it was made (<session>/edits/<id>.words.json, with its picture credits added to the description); empty,
   * to be written, only when neither exists (episodes and segments have no drafted words).
   */
  captions: { caption: string; youtubeTitle: string; youtubeDescription: string };
  /** The credit lines owed for the CC BY / BY-SA deck pictures it shows, to go in its description. */
  credits?: string[];
  profileId?: string;
  targets: ReviewTarget[];
  issues: ReviewIssue[];
}

/** One outbox item as the Publishing tab lists it. Request ids and receipts are only in the diagnostics. */
export interface OutboxRow {
  id: string;
  key: string;
  title: string;
  profileId: string;
  platform: PublishPlatform;
  destinationId?: string;
  uploadPostProfile?: string;
  handle?: string;
  state: OutboxState;
  /** Where it is: still on this computer, handed to the provider, nobody knows, or finished. */
  where: 'local' | 'provider' | 'unknown' | 'done';
  scheduledAt?: string;
  timezone: string;
  localTime?: string;
  test?: boolean;
  auto?: boolean;
  hold?: { reason: HoldReason; detail: string; action: string };
  detail?: string;
  url?: string;
  updatedAt: string;
}

export interface OutboxView {
  summary: OutboxSummary;
  stop: StopState;
  rows: OutboxRow[];
}

/** What happened to each destination of a batch approval, on its own. */
export interface ApprovalResult {
  key: string;
  destinationId: string;
  ok: boolean;
  state?: OutboxState;
  detail: string;
}

/** What one approval did for one destination: sent, joined what was there, or left alone and why. */
export interface DestinationNote {
  destinationId: string;
  profileId: string;
  platform: PublishPlatform;
  /** The outbox item that speaks for it now. */
  itemId?: string;
  outcome: 'sent' | 'already-posted' | 'on-its-way' | 'same-account';
  detail: string;
}
