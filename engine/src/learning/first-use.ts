import fsp from 'node:fs/promises';
import path from 'node:path';
import type { CreatorProfile, DeckCheck, Destination, OutboxItem, ProfileView } from '@yapped/shared';
import { profileView } from '../publish/views.js';
import type { JsonStore } from '../publish/store.js';
import { recordIdeas } from '../today.js';
import { acceptedByJoel, type SessionFacts, type SkipDecision, type TasteVerdict } from './model.js';

/**
 * The first-use path for when Joel sits down with the studio for the first time after the build (the
 * brief's section 16), worked out from the records rather than ticked by hand:
 *
 * 1. Confirm the profile and account mappings and the device choices.
 * 2. Record one directed challenge (a deck that passes its checks, the produced-challenge preset).
 * 3. Review its complete cut and its best moment.
 * 4. One local, private rehearsal of a show (recording only) before the first public one.
 * 5. Choose the publishing policy for the exact connected destinations.
 *
 * Read only, like the rest of the learning view: nothing here writes a record, migrates the old posts
 * file, enables a policy or asks a provider anything. A step says "done" only when the records show it
 * was done; what cannot be known from here (the camera and mic are the browser's) says so.
 */

export type StepState = 'done' | 'todo' | 'waiting' | 'yours';

export interface StepItem {
  label: string;
  /** ok: seen to be fine. missing: seen not to be. unknown: not looked at, or cannot be from here. */
  state: 'ok' | 'missing' | 'unknown';
  detail: string;
  fix?: string;
}

export interface FirstUseStep {
  n: 1 | 2 | 3 | 4 | 5;
  id: 'mappings' | 'challenge' | 'review' | 'rehearsal' | 'publishing';
  title: string;
  /** done: the records show it. todo: Joel's to do next. waiting: needs an earlier step. yours: only Joel can say (a policy is his choice). */
  state: StepState;
  summary: string;
  items: StepItem[];
  /** Where in the studio it is done. Only ever a link: nothing here changes a setting. */
  link?: { tab: 'publish' | 'live' | 'today' | 'learning'; label: string };
}

/** The prepared session card for step 2. */
export interface ChallengeCard {
  preset: 'produced-challenge';
  deck: { id: string; title: string; format: string; reason: string; warnings: DeckCheck[] } | null;
  /** How many decks were checked, and how many a check blocks from a produced recording. */
  checked: number;
  blocked: number;
  /** Why no deck was offered, when none was. */
  why?: string;
}

/** The session to review in step 3: the newest directed recording. */
export interface ReviewCard {
  sessionId: string;
  preset: string;
  deckTitle?: string;
  edit: string;
  /** The whole game cut (the episode, or the editor's whole-game edit) and the picker's first Short. */
  completeCut: { id: string; title?: string } | null;
  bestMoment: { id: string; title?: string; belowBar: boolean } | null;
  /** Joel's decisions on this session's Shorts so far (posts, Skips, taste verdicts). */
  decisions: number;
}

export interface FirstUse {
  at: string;
  steps: FirstUseStep[];
  /** Each show's cohost, so the Today preflight checks the layout for the cohost the session will really have. */
  channels: { id: string; name: string; persona: string }[];
  challenge: ChallengeCard;
  review: ReviewCard | null;
  /** Records that could not be read, by name. */
  unreadable: string[];
}

export interface DeckForChallenge {
  id: string;
  /** The title as the creator may see it (a secret deck's is hidden). */
  title: string;
  format: string;
  checks: DeckCheck[];
}

export interface ShowFact {
  id: string;
  title?: string;
  rehearsal: boolean;
  begunAt: number | null;
  endedAt: number | null;
}

export interface FirstUseInputs {
  now: number;
  channels: { id: string; name: string; persona: string; problems: string[] }[];
  profiles: CreatorProfile[];
  destinations: Destination[];
  /** The live voice models and whether each has what it needs (no key is ever read out, only whether one is set). */
  models: { id: string; label: string; ready: boolean; needs?: string }[];
  readerReady: boolean;
  decks: DeckForChallenge[];
  sessions: Record<string, SessionFacts & { edit?: { status?: string; step?: string; episode: boolean } }>;
  items: OutboxItem[];
  skips: SkipDecision[];
  verdicts: TasteVerdict[];
  shows: ShowFact[];
  /**
   * The last time this browser's studio opened the chosen camera and mic in a preflight, and whether both
   * came up. Only the studio can know it (the devices are the browser's), so it is passed in, not read.
   */
  devices?: { ok: boolean; at: string };
  unreadable: string[];
}

// Step 2 asks for a produced challenge. A blind challenge is ordinary blind play with technical help only,
// and planned entertainment is not a challenge: neither may stand in for it.
const DIRECTED = new Set(['produced-challenge']);

export function mappingStep(inputs: Pick<FirstUseInputs, 'channels' | 'profiles' | 'destinations' | 'models' | 'readerReady' | 'devices'>, views: ProfileView[]): FirstUseStep {
  const items: StepItem[] = [];
  for (const channel of inputs.channels) {
    const profile = views.find((p) => p.id === channel.id || p.channels.includes(channel.id));
    items.push(
      channel.problems.length
        ? { label: `Show "${channel.name}"`, state: 'missing', detail: channel.problems.join(' '), fix: 'Edit the show on the phone Today sheet, or its file under channels/.' }
        : { label: `Show "${channel.name}"`, state: 'ok', detail: `Cohost ${channel.persona}${profile ? `, posts as ${profile.name}` : ''}.` },
    );
  }
  for (const p of views) {
    if (!p.destinations.length) {
      items.push({ label: `Profile ${p.name}`, state: 'missing', detail: 'No destination is set up: nothing to post to.', fix: 'Name its Upload-Post profile in Publishing.' });
      continue;
    }
    for (const d of p.destinations) {
      const who = d.handle ? `@${d.handle}` : d.uploadPostProfile ? `Upload-Post profile ${d.uploadPostProfile}` : 'no account named';
      items.push({
        label: `${p.name} on ${d.platform}`,
        // Connected only when a read-only check against Upload-Post said so; named but unchecked is unknown.
        state: d.trusted ? 'ok' : d.health.state === 'unverified' || d.health.state === 'error' || d.health.state === 'connected' ? 'unknown' : 'missing',
        detail: `${who}. ${d.healthLabel}`,
        ...(d.trusted ? {} : { fix: 'Check it in Publishing (a read-only look at Upload-Post).' }),
      });
    }
  }
  if (!views.length) items.push({ label: 'Publishing profiles', state: 'missing', detail: 'No publishing profile is recorded yet.', fix: 'Open Publishing: it brings in each show as a profile.' });

  const ready = inputs.models.filter((m) => m.ready);
  items.push(
    ready.length
      ? { label: 'Cohost voice', state: 'ok', detail: `Can run on ${ready.map((m) => m.label).join(', ')}.` }
      : { label: 'Cohost voice', state: 'missing', detail: 'No live voice model has its key set.', fix: `Set one of: ${[...new Set(inputs.models.map((m) => m.needs).filter(Boolean))].join('; ')} (in .env).` },
  );
  items.push(inputs.readerReady ? { label: 'Reader voice', state: 'ok', detail: 'The item reveals can be spoken.' } : { label: 'Reader voice', state: 'missing', detail: 'The reveals will be shown but not spoken.', fix: 'Set FAL_KEY (in .env).' });
  // The engine cannot see the browser's camera or mic: only the studio's preflight can say what it opened.
  const fixDevices = 'Run "Check camera and mic" here: it opens the chosen ones for a moment and reports their real names.';
  items.push(
    !inputs.devices
      ? { label: 'Camera and microphone', state: 'unknown', detail: 'Chosen in the studio, on this browser. Not checked yet.', fix: fixDevices }
      : inputs.devices.ok
        ? { label: 'Camera and microphone', state: 'ok', detail: `Both opened in a preflight on this browser (${inputs.devices.at}).` }
        : { label: 'Camera and microphone', state: 'missing', detail: `The last preflight on this browser (${inputs.devices.at}) could not open both.`, fix: fixDevices },
  );

  const missing = items.filter((i) => i.state === 'missing').length;
  const unknown = items.filter((i) => i.state === 'unknown').length;
  return {
    n: 1,
    id: 'mappings',
    title: 'Confirm profiles, accounts and devices',
    // Done only when everything was seen to be fine: a thing nobody checked is not confirmed.
    state: missing || unknown ? 'todo' : 'done',
    summary: missing ? `${missing} thing${missing === 1 ? '' : 's'} not set up, ${unknown} not checked.` : unknown ? `Nothing missing; ${unknown} not checked from here.` : 'Everything checked.',
    items,
    link: { tab: 'publish', label: 'Open Publishing' },
  };
}

/** Pick the deck for the first directed challenge: one no check blocks, never played first. */
export function challengeCard(decks: DeckForChallenge[], sessions: FirstUseInputs['sessions'], now: number): ChallengeCard {
  const passing = decks.filter((d) => !d.checks.some((c) => c.severity === 'block'));
  const lastPlayed = new Map<string, string>();
  for (const s of Object.values(sessions)) {
    const day = `${s.sessionId.slice(0, 10)}T${s.sessionId.slice(11, 19).replace(/-/g, ':')}Z`;
    for (const id of s.deckIds) if ((lastPlayed.get(id) ?? '') < day) lastPlayed.set(id, day);
  }
  const [idea] = recordIdeas(passing, lastPlayed, now, 1);
  const deck = idea ? passing.find((d) => d.id === idea.deckId)! : null;
  return {
    preset: 'produced-challenge',
    deck: deck && idea ? { id: deck.id, title: deck.title, format: deck.format, reason: idea.reason, warnings: deck.checks.filter((c) => c.severity === 'warn') } : null,
    checked: decks.length,
    blocked: decks.length - passing.length,
    ...(deck ? {} : { why: decks.length ? 'Every deck has a check that blocks a produced recording.' : 'There are no decks.' }),
  };
}

/** The newest session recorded with a directed preset, with what there is to review. */
export function reviewCard(inputs: Pick<FirstUseInputs, 'sessions' | 'items' | 'skips' | 'verdicts'>): ReviewCard | null {
  const directed = Object.values(inputs.sessions)
    .filter((s) => s.production?.preset && DIRECTED.has(s.production.preset) && typeof s.recordedSec === 'number')
    .sort((a, b) => b.sessionId.localeCompare(a.sessionId));
  const s = directed[0];
  if (!s) return null;
  const whole = s.shorts.find((x) => x.whole) ?? (s.edits['whole-game'] ? { id: 'whole-game', title: s.edits['whole-game'].title } : undefined);
  const completeCut = s.edit?.episode ? { id: 'episode', ...(whole?.title ? { title: whole.title } : {}) } : whole ? { id: whole.id, ...(whole.title ? { title: whole.title } : {}) } : null;
  // The picker writes its Shorts best first.
  // (Never one below the bar: it is not offered, 2026-12-07.)
  const best = s.shorts.find((x) => !x.whole && x.rendered && !x.belowBar);
  // Only Joel's own decisions: an autopilot or test post is not him watching the cut. A taste verdict keeps
  // a title, not a key, so it counts only on this session's show and only when no other session there
  // has a Short of that title.
  const channel = s.channel ?? 'main';
  const norm = (t: string) => t.trim().toLowerCase();
  const elsewhere = new Set(
    Object.values(inputs.sessions)
      .filter((o) => o.sessionId !== s.sessionId && (o.channel ?? 'main') === channel)
      .flatMap((o) => o.shorts.map((x) => x.title))
      .filter((t): t is string => !!t)
      .map(norm),
  );
  const titles = new Set(s.shorts.map((x) => x.title).filter((t): t is string => !!t).map(norm));
  const decisions =
    inputs.items.filter((i) => i.plan.key.startsWith(`${s.sessionId}/`) && acceptedByJoel(i)).length +
    inputs.skips.filter((k) => k.key.startsWith(`${s.sessionId}/`)).length +
    inputs.verdicts.filter((v) => v.channel === channel && titles.has(norm(v.title)) && !elsewhere.has(norm(v.title))).length;
  return {
    sessionId: s.sessionId,
    preset: s.production!.preset!,
    ...(s.deck?.title ? { deckTitle: s.deck.title } : {}),
    edit: s.edit?.status === 'done' ? (s.edit.step ?? 'Cut') : s.edit?.status ? `${s.edit.status}${s.edit.step ? `: ${s.edit.step}` : ''}` : 'Not cut yet',
    completeCut,
    bestMoment: best ? { id: best.id, ...(best.title ? { title: best.title } : {}), belowBar: best.belowBar } : null,
    decisions,
  };
}

export function firstUse(inputs: FirstUseInputs): FirstUse {
  const views = inputs.profiles.map((p) => profileView(p, inputs.destinations.filter((d) => d.profileId === p.id))).sort((a, b) => a.name.localeCompare(b.name));
  const mappings = mappingStep(inputs, views);
  const challenge = challengeCard(inputs.decks, inputs.sessions, inputs.now);
  const review = reviewCard(inputs);

  const recorded: FirstUseStep = {
    n: 2,
    id: 'challenge',
    title: 'Record one directed challenge',
    state: review ? 'done' : 'todo',
    summary: review
      ? `Recorded ${review.sessionId.slice(0, 16)} as a ${review.preset.replace(/-/g, ' ')}${review.deckTitle ? ` (${review.deckTitle})` : ''}.`
      : challenge.deck
        ? `Ready: ${challenge.deck.title}, as a produced challenge. ${challenge.blocked ? `${challenge.blocked} of ${challenge.checked} decks are held back by a check.` : ''}`.trim()
        : (challenge.why ?? 'No deck to offer.'),
    // The next deck's warnings only while there is a challenge still to record: once one is, they would read as about it.
    items: challenge.deck && !review ? challenge.deck.warnings.map((w) => ({ label: 'Worth a look', state: 'unknown' as const, detail: w.message })) : [],
    link: { tab: 'live', label: 'Open the Live session' },
  };

  const reviewed: FirstUseStep = {
    n: 3,
    id: 'review',
    title: 'Review the complete cut and the best moment',
    state: !review ? 'waiting' : review.decisions > 0 ? 'done' : 'todo',
    summary: !review
      ? 'After the directed challenge is recorded and cut.'
      : review.decisions > 0
        ? `${review.decisions} decision${review.decisions === 1 ? '' : 's'} made on its Shorts.`
        : `${review.edit}. Nothing decided on it yet.`,
    items: review
      ? [
          { label: 'Complete cut', state: review.completeCut ? 'ok' : 'missing', detail: review.completeCut ? (review.completeCut.title ?? review.completeCut.id) : 'No whole-game cut yet.' },
          {
            label: 'Best moment',
            state: review.bestMoment ? 'ok' : 'missing',
            detail: review.bestMoment ? `${review.bestMoment.title ?? review.bestMoment.id}${review.bestMoment.belowBar ? ' (the picker put it below its own bar)' : ''}` : 'No Short rendered yet.',
          },
        ]
      : [],
    link: { tab: 'publish', label: 'Review in Publishing' },
  };

  const rehearsals = inputs.shows.filter((s) => s.rehearsal && s.begunAt !== null);
  const publicShows = inputs.shows.filter((s) => !s.rehearsal && s.begunAt !== null);
  const rehearsal: FirstUseStep = {
    n: 4,
    id: 'rehearsal',
    title: 'One private rehearsal before the first public show',
    state: rehearsals.some((s) => s.endedAt !== null) ? 'done' : 'todo',
    summary: rehearsals.length
      ? `${rehearsals.length} rehearsal${rehearsals.length === 1 ? '' : 's'} run (recorded, never streamed)${rehearsals.some((s) => s.endedAt !== null) ? '' : '; none has ended yet'}.`
      : 'No show has been rehearsed. A new show starts in rehearsal: recorded only, never streamed.',
    items: publicShows.length ? [{ label: 'Shows with rehearsal off', state: 'unknown', detail: `${publicShows.length} show${publicShows.length === 1 ? '' : 's'} began with rehearsal turned off.` }] : [],
    link: { tab: 'live', label: 'Open the Show panel on the Live session' },
  };

  const connected = views.flatMap((p) => p.destinations.filter((d) => d.trusted).map((d) => ({ p, d })));
  const publishing: FirstUseStep = {
    n: 5,
    id: 'publishing',
    title: 'Choose the publishing policy for the connected destinations',
    state: connected.length ? 'yours' : 'waiting',
    summary: connected.length
      ? `${connected.length} destination${connected.length === 1 ? '' : 's'} connected. The policy is yours to choose; nothing here changes it.`
      : 'No destination is connected yet (checked against Upload-Post), so there is nothing to set a policy for.',
    items: views.map((p) => ({
      label: p.name,
      state: 'unknown' as const,
      detail: `Approval ${p.approval}, autopilot ${p.autopilotOn ? 'on' : 'off'}, ${p.visibility}. Connected: ${
        p.destinations
          .filter((d) => d.trusted)
          .map((d) => d.platform)
          .join(', ') || 'none'
      }.`,
    })),
    link: { tab: 'publish', label: 'Open Publishing' },
  };

  return {
    at: new Date(inputs.now).toISOString(),
    steps: [mappings, recorded, reviewed, rehearsal, publishing],
    channels: inputs.channels.map((c) => ({ id: c.id, name: c.name, persona: c.persona })),
    challenge,
    review,
    unreadable: inputs.unreadable,
  };
}

// ---------- Reading ----------

/** The publishing profiles and destinations as recorded, read only (opening the Publishing tab is what brings the shows in). */
export async function readProfiles(store: JsonStore, unreadable: string[]): Promise<{ profiles: CreatorProfile[]; destinations: Destination[] }> {
  const [profiles, destinations] = await Promise.all([store.list<CreatorProfile>('profiles'), store.list<Destination>('destinations')]);
  unreadable.push(...profiles.corrupt, ...destinations.corrupt);
  return { profiles: profiles.records, destinations: destinations.records };
}

/** Every show's rehearsal flag and whether it ran, from `projects/_shows/<id>/show.json`. */
export async function readShows(projectsDir: string, unreadable: string[]): Promise<ShowFact[]> {
  const root = path.join(projectsDir, '_shows');
  const out: ShowFact[] = [];
  for (const id of (await fsp.readdir(root).catch(() => [] as string[])).sort()) {
    let text: string;
    try {
      text = await fsp.readFile(path.join(root, id, 'show.json'), 'utf8');
    } catch {
      continue;
    }
    try {
      const s = JSON.parse(text) as { rehearsal?: unknown; begunAt?: unknown; endedAt?: unknown; rundown?: { title?: unknown } };
      out.push({
        id,
        ...(typeof s.rundown?.title === 'string' ? { title: s.rundown.title } : {}),
        // An old record without the flag was not a rehearsal anyone chose: count it as not one.
        rehearsal: s.rehearsal === true,
        begunAt: typeof s.begunAt === 'number' ? s.begunAt : null,
        endedAt: typeof s.endedAt === 'number' ? s.endedAt : null,
      });
    } catch {
      unreadable.push(`_shows/${id}/show.json`);
    }
  }
  return out;
}

/** How a session's edit stands, from produce.json, and whether it has a full episode. */
export async function readEdit(projectsDir: string, sessionId: string): Promise<{ status?: string; step?: string; episode: boolean }> {
  const dir = path.join(projectsDir, sessionId);
  const produce = await fsp
    .readFile(path.join(dir, 'produce.json'), 'utf8')
    .then((t) => JSON.parse(t) as { status?: unknown; step?: unknown })
    .catch(() => null);
  const episode = await fsp.stat(path.join(dir, 'episode', 'episode.mp4')).then(
    () => true,
    () => false,
  );
  return { ...(typeof produce?.status === 'string' ? { status: produce.status } : {}), ...(typeof produce?.step === 'string' ? { step: produce.step } : {}), episode };
}
