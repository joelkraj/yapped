import type { ContentKind, CreatorProfile, DeckCheck, Destination, OutboxItem, OutboxSummary, ProfileStanding, PublishPlatform, ReviewSection, SegmentKind } from '@yapped/shared';
import type { SessionFacts, SkipDecision } from '../learning/model.js';
import { profileView } from '../publish/views.js';
import { recordIdeas, type RecordIdea } from '../today.js';
import type { Idea } from '../plan.js';

/**
 * The Today screen's headquarters: everything that is not the producer's prepared batch, worked out from
 * the records in one read. The batch itself comes from the producer (GET /api/production/batches/today);
 * this says what the studio has to work with (decks, pictures, voices), what is waiting on Joel (recordings
 * not cut, edits running or failed, the Publishing review queue, the long-show review queue), what is going
 * out (the outbox's schedule and anything stuck in it), how each publishing profile stands, and the show
 * rundowns not yet run.
 *
 * Read only, like the first-use path it sits beside: building it writes nothing, opens the publishing
 * records without migrating or syncing them, and asks no provider anything. A profile's state is the one
 * its records hold; only a read-only discovery run, on Joel's tap in Publishing, can make one "connected".
 */

/** Below this a recording is a test, not a session (produce.ts refuses to cut it). */
export const MIN_SESSION_SEC = 45;

export interface HqDeck {
  id: string;
  /** As the creator may see it: a secret deck's title is hidden. */
  title: string;
  format: string;
  /** How many items have a picture on disk, where the format shows pictures; null where it shows none. Counts only, never names. */
  pictures: { ready: number; missing: number } | null;
  /** Checks that stop a produced recording, in the creator's words (no item named). */
  blocked: DeckCheck[];
  warnings: number;
  /** When it was last recorded (ISO), or null. */
  lastPlayed: string | null;
}

export type SessionStage = 'unedited' | 'interrupted' | 'waiting' | 'editing' | 'failed' | 'too-short' | 'ready' | 'done';

export interface HqSession {
  sessionId: string;
  /** When it was recorded (ISO, from its id). */
  at: string;
  channel: string;
  title?: string;
  format?: string;
  recordedSec?: number;
  preset?: string;
  briefId?: string;
  stage: SessionStage;
  /** What the edit is doing, or did last. */
  step?: string;
  error?: string;
  /** Shorts the editor rendered from it, and how many of its videos are in the Publishing review queue. */
  shorts: number;
  awaiting: number;
  /** Whether a whole-game cut or full episode was made. */
  completeCut: boolean;
  /** The long-show review queue, when the recording was edited a window at a time. */
  long?: { proposed: number; alternatives: number; belowBar: number; nothing?: string };
}

export interface Inventory {
  /** Recorded and long enough, with no edit started. */
  unedited: HqSession[];
  /** Recorded, but the camera's timeline was never written (the session was cut off). */
  interrupted: HqSession[];
  editing: HqSession[];
  failed: HqSession[];
  /** Cut, with videos in the review queue (or long-show moments proposed), newest first. */
  ready: HqSession[];
  /** The Publishing review queue's length: the same number its "Waiting for review" heading shows. */
  awaitingReview: number;
  longReview: { sessions: number; proposed: number; alternatives: number };
  /** Edits refused as too short to cut: tests, set aside quietly. */
  tooShort: number;
}

export interface HqScheduled {
  id: string;
  key: string;
  title: string;
  platform: PublishPlatform;
  profileId: string;
  at: string;
  /** On this computer (not handed over yet) or held by Upload-Post. */
  where: 'computer' | 'provider';
  auto: boolean;
}

/**
 * What the Publishing review queue holds, by kind, so Today can say what its one number is made of.
 * picked: Shorts the editor picked and rendered; wholeGame: the whole game cut down to one Short;
 * episodes: full-length episodes; other: edits the editor's list does not name (cut by hand, or left
 * from an earlier edit of the session).
 */
export interface HqReview {
  total: number;
  picked: number;
  wholeGame: number;
  episodes: number;
  other: number;
  /** How many recordings they come from. */
  sessions: number;
  /** The same list by the review's own sections: Shorts, hand-cut edits, full episodes, segment videos. */
  sections: Record<ReviewSection, number>;
  /**
   * The two separate steps. editorial: cuts Joel has not approved yet (or that were rendered again since).
   * authorize: cuts he approved that still wait for him to choose where and when they go. Nothing in
   * either is sent: only an authorization sends.
   */
  editorial: number;
  authorize: number;
}

export interface HqPublishing {
  /** Videos in the Publishing review queue, waiting for a yes or a Skip: exactly the list Publishing shows. */
  awaitingApproval: number;
  review: HqReview;
  scheduled: HqScheduled[];
  /** Outbox items a person should look at. */
  attention: { blocked: number; failed: number; unknown: number };
  published7d: number;
  paused: boolean;
  authBlocked: boolean;
  /** The old posts file's schedule, while it has not been carried over into the outbox. */
  legacyScheduled: { key: string; title: string; at: string }[];
}

export type ProfileState = ProfileStanding | 'not-brought-in';

export interface HqProfile {
  id: string;
  name: string;
  state: ProfileState;
  /** Plain words for the state. */
  label: string;
  destinations: { platform: PublishPlatform; state: string; handle?: string; trusted: boolean }[];
  autopilotOn: boolean;
}

export interface HqShow {
  id: string;
  title: string;
  rehearsal: boolean;
  state: 'planned' | 'running';
  createdAt: number | null;
  segments: { id: string; kind: SegmentKind; title: string; deckId?: string; budgetSec?: number }[];
  /** The rundown's time budget in minutes, counting only segments that have one. */
  minutes: number | null;
}

export interface Headquarters {
  at: string;
  /** Today in the creator's time zone (YYYY-MM-DD), the day a producer's batch is meant for. */
  day: string;
  timezone: string;
  decks: HqDeck[];
  voices: { cohost: { id: string; label: string; ready: boolean }[]; reader: boolean };
  /** What to record when the producer has prepared nothing: decks no check blocks, never played first. */
  ideas: RecordIdea[];
  /** Which sessions were recorded from which saved brief, so a prepared challenge can show it was done. */
  recordedBriefs: Record<string, string[]>;
  inventory: Inventory;
  publishing: HqPublishing;
  profiles: HqProfile[];
  shows: HqShow[];
  unreadable: string[];
}

export interface HqDeckInput {
  id: string;
  title: string;
  format: string;
  pictures: { ready: number; missing: number } | null;
  checks: DeckCheck[];
}

export interface HqSessionInput {
  /** A live session (it has session.json), not a capture test. */
  live: boolean;
  produce: { status?: string; step?: string; error?: string; episode: boolean; long: boolean } | null;
  queue: { proposed: number; alternatives: number; belowBar: number; nothing?: string } | null;
}

export interface LegacyPost {
  key: string;
  title: string;
  status: string;
  at?: string;
}

export interface ShowInput {
  id: string;
  title: string;
  rehearsal: boolean;
  createdAt: number | null;
  begunAt: number | null;
  endedAt: number | null;
  segments: HqShow['segments'];
}

/** One entry of the Publishing review queue, as much of it as Today needs. */
export interface ReviewEntry {
  sessionId: string;
  editId: string;
  kind: ContentKind;
  /** The review section it is in. Unset (an older reader): worked out as before. */
  section?: ReviewSection;
  /** Whether Joel approved this cut editorially. */
  approved?: boolean;
}

export interface HqInputs {
  now: number;
  /** The Publishing review queue (publish/routes.ts reviewQueue), read the same way Publishing reads it. */
  review: ReviewEntry[];
  timezone: string;
  decks: HqDeckInput[];
  models: { id: string; label: string; ready: boolean }[];
  readerReady: boolean;
  planned: Idea[];
  channels: { id: string; name: string; uploadPostProfile?: string }[];
  sessions: Record<string, SessionFacts>;
  more: Record<string, HqSessionInput>;
  items: OutboxItem[];
  summary: Pick<OutboxSummary, 'paused' | 'authBlocked'>;
  skips: SkipDecision[];
  legacy: LegacyPost[];
  /** Whether the old posts file has been carried into the outbox (then its entries are the outbox's). */
  migrated: boolean;
  profiles: CreatorProfile[];
  destinations: Destination[];
  shows: ShowInput[];
  unreadable: string[];
}

/** The calendar day in a time zone, as YYYY-MM-DD. */
export function dayIn(now: number, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return new Date(now).toISOString().slice(0, 10);
  }
}

/** A session id (2026-11-27-19-46-20-6b90ef) as the ISO time it was recorded. */
export const sessionTime = (id: string) => `${id.slice(0, 10)}T${id.slice(11, 19).replace(/-/g, ':')}Z`;

// Outbox states that still owe Joel nothing (it is out, or on its way) versus those someone has to look at.
const SCHEDULED_HERE = new Set(['draft', 'ready', 'submitting']);
const SCHEDULED_THERE = new Set(['remotely-scheduled', 'processing']);

function sessionsOf(inputs: HqInputs): HqSession[] {
  const out: HqSession[] = [];
  const queued = new Map<string, number>();
  for (const r of inputs.review) queued.set(r.sessionId, (queued.get(r.sessionId) ?? 0) + 1);
  for (const [id, facts] of Object.entries(inputs.sessions)) {
    const more = inputs.more[id];
    if (!more?.live) continue;
    // The Shorts offered: the game kept whole counts (it is the session's first Short since 2026-12-07);
    // one below the bar is not offered, so it does not.
    const rendered = facts.shorts.filter((s) => s.rendered && !s.belowBar);
    const awaiting = queued.get(id) ?? 0;
    const p = more.produce;
    const tooShort = typeof facts.recordedSec === 'number' && facts.recordedSec < MIN_SESSION_SEC;
    const stage: SessionStage = !p
      ? facts.recordedSec === undefined
        ? 'interrupted'
        : tooShort
          ? 'too-short'
          : 'unedited'
      : p.status === 'failed'
        ? /^Too short/i.test(p.error ?? '')
          ? 'too-short'
          : 'failed'
        : p.status === 'working'
          ? 'editing'
          : p.status === 'waiting'
            ? 'waiting'
            : awaiting > 0 || (more.queue?.proposed ?? 0) > 0
              ? 'ready'
              : 'done';
    out.push({
      sessionId: id,
      at: sessionTime(id),
      channel: facts.channel ?? 'main',
      ...(facts.deck?.title ? { title: facts.deck.title } : {}),
      ...(facts.deck?.format ? { format: facts.deck.format } : {}),
      ...(facts.recordedSec !== undefined ? { recordedSec: Math.round(facts.recordedSec) } : {}),
      ...(facts.production?.preset ? { preset: facts.production.preset } : {}),
      ...(facts.production?.briefId ? { briefId: facts.production.briefId } : {}),
      stage,
      ...(p?.step ? { step: p.step } : {}),
      ...(p?.error ? { error: p.error } : {}),
      shorts: rendered.length,
      awaiting,
      completeCut: !!p?.episode || facts.shorts.some((s) => s.whole && s.rendered),
      ...(more.queue ? { long: more.queue } : {}),
    });
  }
  return out.sort((a, b) => b.sessionId.localeCompare(a.sessionId));
}

const STATE_LABEL: Record<ProfileState, string> = {
  unconfigured: 'Not set up: no account to post to.',
  unverified: 'Named, not checked: its accounts have not been checked against Upload-Post.',
  connected: 'Connected: every account checked against Upload-Post.',
  'needs-attention': 'Needs attention: an account is signed out or gone.',
  'not-brought-in': 'Not in Publishing yet: opening Publishing brings it in.',
};

export function profilesOf(inputs: Pick<HqInputs, 'profiles' | 'destinations' | 'channels'>): HqProfile[] {
  const views = inputs.profiles.map((p) => ({ p, view: profileView(p, inputs.destinations.filter((d) => d.profileId === p.id)) }));
  const out: HqProfile[] = views.map(({ p, view }) => ({
    id: view.id,
    name: view.name,
    state: view.standing,
    label: STATE_LABEL[view.standing],
    destinations: view.destinations.map((d) => ({ platform: d.platform, state: d.health.state, ...(d.handle ? { handle: d.handle } : {}), trusted: d.trusted })),
    autopilotOn: p.policy.autopilot.on,
  }));
  // A show whose profile has not been brought into Publishing yet: say what its settings name, never more.
  const covered = new Set(inputs.profiles.flatMap((p) => [p.id, ...p.channels]));
  for (const c of inputs.channels) {
    if (covered.has(c.id)) continue;
    out.push({
      id: c.id,
      name: c.name,
      state: 'not-brought-in',
      label: c.uploadPostProfile ? `${STATE_LABEL['not-brought-in']} Its settings name an Upload-Post profile, never checked.` : `${STATE_LABEL['not-brought-in']} Its settings name no Upload-Post profile.`,
      destinations: [],
      autopilotOn: false,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The review queue by kind; an edit counts as picked when its session's produce.json lists it as a moment. */
export function reviewBreakdown(inputs: Pick<HqInputs, 'review' | 'sessions'>): HqReview {
  const out: HqReview = {
    total: inputs.review.length,
    picked: 0,
    wholeGame: 0,
    episodes: 0,
    other: 0,
    sessions: new Set(inputs.review.map((r) => r.sessionId)).size,
    sections: { shorts: 0, manual: 0, episodes: 0, segments: 0 },
    editorial: 0,
    authorize: 0,
  };
  for (const r of inputs.review) {
    if (r.editId === 'episode') out.episodes++;
    // A segment video is counted in its own section only, never as an "other edit".
    else if (r.kind === 'segment') void 0;
    else if (r.kind === 'whole-game') out.wholeGame++;
    else if (inputs.sessions[r.sessionId]?.shorts.some((s) => s.id === r.editId && !s.whole)) out.picked++;
    else out.other++;
    const section: ReviewSection = r.section ?? (r.editId === 'episode' ? 'episodes' : r.kind === 'segment' ? 'segments' : r.kind === 'whole-game' || inputs.sessions[r.sessionId]?.shorts.some((s) => s.id === r.editId) ? 'shorts' : 'manual');
    out.sections[section]++;
    if (r.approved) out.authorize++;
    else out.editorial++;
  }
  return out;
}

export function buildHeadquarters(inputs: HqInputs): Headquarters {
  const now = inputs.now;
  // What waits for review is what the Publishing review queue lists, counted by its own rule: Today used to
  // count the editor's picks with no outbox entry, and said 63 where Publishing listed 127.
  const sessions = sessionsOf(inputs);

  const lastPlayed = new Map<string, string>();
  for (const s of Object.values(inputs.sessions)) {
    const at = sessionTime(s.sessionId);
    for (const id of s.deck ? [s.deck.id] : s.deckIds) if ((lastPlayed.get(id) ?? '') < at) lastPlayed.set(id, at);
  }
  const decks: HqDeck[] = inputs.decks
    .map((d) => ({
      id: d.id,
      title: d.title,
      format: d.format,
      pictures: d.pictures,
      blocked: d.checks.filter((c) => c.severity === 'block'),
      warnings: d.checks.filter((c) => c.severity === 'warn').length,
      lastPlayed: lastPlayed.get(d.id) ?? null,
    }))
    .sort((a, b) => a.title.localeCompare(b.title));
  const passing = decks.filter((d) => !d.blocked.length);
  const ideas = recordIdeas(passing, lastPlayed, now, 3, inputs.planned);

  const recordedBriefs: Record<string, string[]> = {};
  for (const s of sessions) if (s.briefId) (recordedBriefs[s.briefId] ??= []).push(s.sessionId);

  const long = sessions.filter((s) => s.long && s.long.proposed > 0);
  const inventory: Inventory = {
    unedited: sessions.filter((s) => s.stage === 'unedited'),
    interrupted: sessions.filter((s) => s.stage === 'interrupted'),
    editing: sessions.filter((s) => s.stage === 'editing' || s.stage === 'waiting'),
    failed: sessions.filter((s) => s.stage === 'failed'),
    ready: sessions.filter((s) => s.stage === 'ready'),
    awaitingReview: inputs.review.length,
    longReview: { sessions: long.length, proposed: long.reduce((n, s) => n + s.long!.proposed, 0), alternatives: long.reduce((n, s) => n + s.long!.alternatives, 0) },
    tooShort: sessions.filter((s) => s.stage === 'too-short').length,
  };

  const scheduled: HqScheduled[] = inputs.items
    .filter((i) => i.plan.scheduledAt && (SCHEDULED_HERE.has(i.state) || SCHEDULED_THERE.has(i.state)))
    .map((i) => ({
      id: i.plan.id,
      key: i.plan.key,
      title: i.plan.title,
      platform: i.plan.platform,
      profileId: i.plan.profileId,
      at: i.plan.scheduledAt!,
      where: SCHEDULED_THERE.has(i.state) ? ('provider' as const) : ('computer' as const),
      auto: !!i.plan.auto,
    }))
    .sort((a, b) => a.at.localeCompare(b.at));
  const count = (state: string) => inputs.items.filter((i) => i.state === state).length;
  const weekAgo = now - 7 * 86_400_000;
  const publishing: HqPublishing = {
    awaitingApproval: inputs.review.length,
    review: reviewBreakdown(inputs),
    scheduled,
    attention: { blocked: count('blocked'), failed: count('failed'), unknown: count('outcome-unknown') },
    published7d: inputs.items.filter((i) => i.state === 'published' && !i.plan.test && Date.parse(i.published?.publishedAt ?? i.updatedAt) >= weekAgo).length,
    paused: inputs.summary.paused,
    authBlocked: !!inputs.summary.authBlocked,
    // Once carried over, the old file's schedule is the outbox's: counting both would show it twice.
    legacyScheduled: inputs.migrated
      ? []
      : inputs.legacy
          .filter((p) => p.status === 'scheduled' && p.at)
          .map((p) => ({ key: p.key, title: p.title, at: p.at! }))
          .sort((a, b) => a.at.localeCompare(b.at)),
  };

  const shows: HqShow[] = inputs.shows
    .filter((s) => s.endedAt === null)
    .map((s) => {
      const budgets = s.segments.map((g) => g.budgetSec).filter((n): n is number => typeof n === 'number' && n > 0);
      return {
        id: s.id,
        title: s.title,
        rehearsal: s.rehearsal,
        state: s.begunAt === null ? ('planned' as const) : ('running' as const),
        createdAt: s.createdAt,
        segments: s.segments,
        minutes: budgets.length ? Math.round(budgets.reduce((a, b) => a + b, 0) / 60) : null,
      };
    })
    // A show already running first; then the newest plans.
    .sort((a, b) => (a.state === b.state ? (b.createdAt ?? 0) - (a.createdAt ?? 0) : a.state === 'running' ? -1 : 1));

  return {
    at: new Date(now).toISOString(),
    day: dayIn(now, inputs.timezone),
    timezone: inputs.timezone,
    decks,
    voices: { cohost: inputs.models.map((m) => ({ id: m.id, label: m.label, ready: m.ready })), reader: inputs.readerReady },
    ideas,
    recordedBriefs,
    inventory,
    publishing,
    profiles: profilesOf(inputs),
    shows,
    unreadable: inputs.unreadable,
  };
}
