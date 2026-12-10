import { randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Deck, DirectorCue, EditorialMarker, GameState, KnowledgeLevel, LiveCommand, LiveEvent, MarkerKind, Participation, ProductionBrief, ProductionPolicy, Proposal, ShowState } from '@yapped/shared';
import type { Game } from '../game/game.js';
import { contextBlock, playsToTheCount } from '../cohost/context.js';
import { createStoryKeeper, storyText, type ShowStory } from '../cohost/story.js';
import type { LiveCohost } from '../live/grok-voice.js';
import { createDirector, type Director } from './director.js';
import { forRecipient, revealedOf } from './knowledge.js';
import { createLedger, type LedgerEntry } from './ledger.js';
import { PARTICIPATIONS } from './policy.js';

/**
 * Direction, participation and the creator's own controls for one live connection (brief 4.3, 4.4, 5.3).
 *
 * The session (live/socket.ts) hands this every log entry, every command it does not handle itself,
 * its cohost (to be guarded), and the cohost's events as they arrive. In return:
 *
 * - The editorial ledger is kept as the round is played, and written to the log, the recording and the
 *   project (editorial.json), with the markers.
 * - Under a production, the director's proposals are checked on receipt and again just before they are
 *   carried out (show, segment, revision, expiry, phase, the recipient's knowledge, and what the text
 *   would give away), paced to one private cue at a time, and carried out: a cue goes to the creator's
 *   monitor only (the `direction` event: never spoken, never on the program), context goes to the cohost
 *   through the conductor's named aside, a marker goes to the edit.
 * - How the cohost takes part (active, occasional, listening, offstage) and the emergency mute decide
 *   whether it may be asked for a line, start one itself, or be heard at all.
 * - Hold pauses the game at its next safe boundary. Marks, bad takes and exclusions are kept on the
 *   session clock.
 *
 * Nothing here can stop the game or the recording: the director runs inside a guard, and a director
 * that throws, or a model that does not answer in time, costs a suggestion and nothing else.
 */

export interface DirectionDeps {
  connectionId: string;
  showId?: string;
  segmentId?: string;
  production: { policy: ProductionPolicy; brief: ProductionBrief } | null;
  deck: Deck | null;
  cohostName: string;
  send(event: LiveEvent): void;
  /** Into the log and the recording. */
  keep(entry: Record<string, unknown>): void;
  /** Into the log only. */
  log(entry: Record<string, unknown>): void;
  game(): Game | null;
  /** How long nobody has been talking, in ms. */
  quietFor(): number;
  /**
   * How long the creator's microphone has been without a voice, in ms (Set.micQuietFor): the one live
   * signal that they have started a line, a second before the ears have a word of it. Left out, the
   * log's own speech entries are all there is.
   */
  creatorQuietFor?(): number;
  /** Context for the cohost, through the conductor: a named aside, replaced by the next of its name. */
  aside(text: string, name: string): void;
  /** Stop the cohost's reply now playing, as if the creator had cut it off where it stands. */
  cutCohost(): void;
  /** One question to the quick model, for rewording a cue. Left out, cues are shown as planned. */
  think?(system: string, user: string): Promise<string | null>;
  /** How long a rewording may take before the planned words are used. */
  thinkMs?: number;
  createDirector?: typeof createDirector;
  now?: () => number;
  /**
   * The show's story so far, for a connection opened with `show=` (cohost/story.ts): kept up to date from
   * this connection's entries and saved with `saveStory`, so the next segment or connection carries it on.
   */
  story?: ShowStory;
  saveStory?: (story: ShowStory) => Promise<void>;
  /** The creator's name, for the story told to the cohost. */
  creatorName?: string;
}

/** How many words a cue may have: one glance during a performance. */
export const CUE_WORDS = { least: 3, most: 7 } as const;
/** An occasional contributor starts a line of its own only after it has been this quiet. */
export const OCCASIONAL_QUIET_MS = 60_000;
/** A line of the creator's invites a listening cohost for this long. */
const INVITE_HOLDS_MS = 20_000;
/**
 * A cue waits for a breath: it goes up only once the creator has been quiet this long (cue-eval.md: on
 * 37 recorded sessions, 8 of 55 produced cues went up in the middle of one of Joel's lines, most of them
 * at a sale or the end, exactly when he was reacting to it). One he asked for goes up at once.
 */
export const CUE_AFTER_BREATH_MS = 700;
/** A you-start never closed by a you-stop (a dropped message) stops counting as talking after this long. */
const TALK_OPEN_AT_MOST_MS = 15_000;
/** A partial reading of the ears means they are still mid-line for this long after it. */
const HEARING_HOLDS_MS = 1200;
/**
 * A cue not up within this long of the moment it is about is dropped: by then the moment has passed
 * (cue-eval.md: the ones that waited longer went up 6 to 12 s late, after the talk had moved on).
 */
export const CUE_FRESH_MS = 6000;
/** A cue that had to wait for a breath still gets this long on the monitor (never more than its own life). */
const CUE_UP_AT_LEAST_MS = 6000;
/** A mark pressed longer ago than this (or in the future) is taken as pressed now. */
const MARK_CLOCK_SLACK_MS = 10 * 60_000;
const REWORD = 'You reword one private cue for the creator of a live show, shown on their monitor while they perform. Keep its meaning and its direction. Three to seven plain words, no quotes, and never the name of anything in the game. Reply with the cue and nothing else.';

const BOUNDARY: Record<string, ReadonlySet<string>> = {
  'blind-auction': new Set(['intro', 'sold', 'finished']),
  'blind-ranking': new Set(['intro', 'placed', 'finished']),
};
const BOUNDARY_ELSE = new Set(['intro', 'solved', 'finished']);
const MARKS_BY_CREATOR: ReadonlySet<MarkerKind> = new Set(['mark', 'bad-take', 'exclude-start', 'exclude-end']);
const RANK = { low: 0, normal: 1, high: 2 } as const;
/** Entries this module writes itself: never read back as something that happened. */
const OWN = new Set(['ledger', 'proposal', 'marker', 'direction', 'show', 'health', 'participation', 'hold', 'mute']);

/** Direction outcomes kept for editorial.json: a five-hour show must not grow this without end (each is in the log too). */
const OUTCOMES_KEPT = 2000;
/** A changed story is saved this long after the change, so a burst of changes is one write. */
const STORY_SAVE_MS = 3000;

const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

/** What a proposal is checked against, on receipt and again just before it is carried out. */
export interface ProposalCheck {
  showId: string;
  segmentId: string;
  revision: number;
  phase: string | undefined;
  now: number;
  knowledge: Record<'creator' | 'cohost', KnowledgeLevel>;
  directionMuted: boolean;
  /** Whether a text gives this recipient anything they may not know yet. */
  leaks(text: string, level: KnowledgeLevel): boolean;
}

/** Why a proposal may not be carried out now, or null when it may. The only actions this session carries out are a cue, cohost context and a marker. */
export function checkProposal(p: Proposal, at: ProposalCheck): string | null {
  const action = p.action;
  if (action.kind !== 'cue' && action.kind !== 'cohost-context' && action.kind !== 'mark') return `"${action.kind}" is not something the producer may do here`;
  const recipient = action.kind === 'cue' ? 'creator' : action.kind === 'cohost-context' ? 'cohost' : 'editor';
  if (p.recipient !== recipient) return `a ${action.kind} is for the ${recipient}, not the ${p.recipient}`;
  if (p.showId !== at.showId) return 'it was made for another show';
  if (p.segmentId !== at.segmentId) return 'it was made for another segment';
  if (p.revision !== at.revision) return 'the board has moved on since it was made';
  if (at.now >= p.expiresAt) return 'it expired';
  if (p.phase && at.phase && p.phase !== at.phase) return 'the game is in another phase now';
  if (recipient !== 'editor') {
    if (p.knowledge !== at.knowledge[recipient]) return `it was checked for ${p.knowledge}, and the ${recipient} is ${at.knowledge[recipient]}`;
    if (at.directionMuted) return 'direction is muted';
  }
  if (action.kind === 'cue') {
    const n = words(action.cue.text);
    if (n < CUE_WORDS.least || n > CUE_WORDS.most) return `a cue is ${CUE_WORDS.least} to ${CUE_WORDS.most} words`;
    if (action.cue.revision !== p.revision || action.cue.showId !== p.showId || action.cue.segmentId !== p.segmentId) return 'the cue and its proposal disagree';
    if (at.leaks(`${action.cue.text}\n${action.cue.context ?? ''}`, p.knowledge)) return 'it would give the creator something they may not know yet';
  }
  if (action.kind === 'cohost-context' && at.leaks(action.text, p.knowledge)) return 'it would give the cohost something it may not know yet';
  // (Not how an earlier moment did with an audience, and no push to turn the heat up: see cohost/context.ts.)
  if (action.kind === 'cohost-context' && playsToTheCount(action.text)) return 'the cohost is never told how a moment did with an audience, or pushed to escalate';
  return null;
}

export interface Direction {
  /** A log entry went in. */
  observe(entry: Record<string, unknown>): void;
  /** A command from the studio. True when it was this module's to handle. */
  command(command: LiveCommand): boolean;
  /** The cohost, with every way it can be asked for a line passed through participation and the mute. */
  guard(cohost: LiveCohost): LiveCohost;
  /** One of the cohost's events, as it arrives: true when it must go no further (a reply nobody may hear). */
  drops(event: LiveEvent): boolean;
  /**
   * One of the cohost's events, as it goes out (after waiting behind the reader or for a breath): true
   * for every event of a reply that begins going out while the cohost is muted or offstage. It passed drops() before
   * the mute, so nothing else would stop it.
   */
  withholds(event: LiveEvent): boolean;
  /** Whether the cohost's sound may be played now. */
  audible(): boolean;
  /** Whether the cohost may start a line of its own now (in a quiet stretch, or a gap in the game). */
  mayStartItself(): boolean;
  /** Whether it may react without words (a small sound under them, a laugh): not muted, and on stage. */
  mayReact(): boolean;
  /** Whether the game may be ticked: false while held at a safe boundary. */
  ticks(): boolean;
  /** A memory summary or a story so far, with anything the cohost may not know yet taken out. */
  forCohost(text: string): string;
  /** The show's story so far, under its own heading, as this cohost may be told it now; '' when there is none. */
  storyForCohost(): string;
  /** The project the session is recorded into, and when its camera started. */
  attach(dir: string, startedAtEpochMs: number): void;
  state(): ShowState;
  ledger(): LedgerEntry[];
  markers(): EditorialMarker[];
  /** The session is over: stop, and write editorial.json into the project. */
  close(): Promise<void>;
}

export function createDirection(deps: DirectionDeps): Direction {
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const showId = deps.showId ?? deps.connectionId;
  const segmentId = deps.segmentId ?? 'main';
  const production = deps.production;
  const policy = production?.policy ?? null;
  const ledger = createLedger(deps.connectionId, now);
  const markers: EditorialMarker[] = [];
  const outcomes: Record<string, unknown>[] = [];
  /** How many outcomes were let go to keep the list a size (every one is in the log as well). */
  let outcomesDropped = 0;
  const parts: { at: number; mode: Participation }[] = [];
  /** Every mute and unmute, for the edit: when direction was off, and when the cohost was silenced. */
  const mutes: { what: 'direction' | 'cohost'; muted: boolean; at: number }[] = [];
  let participation: Participation = policy?.participation ?? 'active';
  let directionMuted = false;
  let cohostMuted = false;
  let held = false;
  let holding = false;
  let showRevision = 0;
  let project: { dir: string; startedAt: number } | null = null;
  let closed = false;
  let marksMade = 0;
  /** The cue on the monitor, the one waiting for its turn, and when the last one went up. */
  let showing: DirectorCue | null = null;
  let showingTimer: NodeJS.Timeout | undefined;
  let pending: Proposal | null = null;
  let lastShownAt = -Infinity;
  /** Bumped by a mute: a cue still being worded when it happened is never shown. */
  let generation = 0;
  /** When the creator last said something, and what; when the cohost last spoke. */
  let theirLine: { text: string; at: number } | null = null;
  let itSpokeAt = 0;
  /** The creator's speech as the log shows it: the studio's you-start/you-stop and the ears' readings. */
  let talkOpenAt: number | null = null;
  let hearingAt = -Infinity;
  let lastSoundAt = -Infinity;
  /** Whether the creator is mid-line, or has not yet had a breath after one. */
  const creatorTalking = () => {
    const t = now();
    if (deps.creatorQuietFor && deps.creatorQuietFor() < CUE_AFTER_BREATH_MS) return true;
    if (talkOpenAt !== null && t - talkOpenAt < TALK_OPEN_AT_MOST_MS) return true;
    if (t - hearingAt < HEARING_HOLDS_MS) return true;
    return t - lastSoundAt < CUE_AFTER_BREATH_MS;
  };
  /** The reply now arriving is one nobody may hear. */
  let dropping: number | null = null;
  /** The reply now going out is one that was muted while it waited. */
  let withholding: number | null = null;
  let directorDown = false;
  /** The show's story so far, when this connection belongs to a show; saved a moment after it changes. */
  const keeper = deps.story ? createStoryKeeper(deps.story, { segmentId, names: { creator: deps.creatorName?.trim() || 'the creator', cohost: deps.cohostName }, now }) : null;
  let storyTimer: NodeJS.Timeout | undefined;
  let storySaving: Promise<void> = Promise.resolve();
  const saveStory = () => {
    clearTimeout(storyTimer);
    storyTimer = undefined;
    if (!keeper || !deps.saveStory) return storySaving;
    const story = keeper.story();
    // (One write after another: two at once could leave the older story as the last one written.)
    storySaving = storySaving.then(() => deps.saveStory!(story)).catch((err) => deps.log({ type: 'trace', what: `the show's story could not be saved: ${err instanceof Error ? err.message : String(err)}` }));
    return storySaving;
  };

  const game = () => deps.game();
  const board = (): GameState | null => {
    try {
      return game()?.state() ?? null;
    } catch {
      return null;
    }
  };
  const revision = () => showRevision + (game()?.revision?.() ?? 0);
  const phase = () => (board() as { phase?: string } | null)?.phase;
  const knowledge = (): Record<'creator' | 'cohost', KnowledgeLevel> => policy?.knowledge ?? { creator: 'scripted', cohost: 'scripted' };
  const leaks = (text: string, level: KnowledgeLevel) => !forRecipient(text, deps.deck, level, deps.deck ? revealedOf(board(), deps.deck) : undefined).ok;
  const checkNow = (p: Proposal) => checkProposal(p, { showId, segmentId, revision: revision(), phase: phase(), now: now(), knowledge: knowledge(), directionMuted, leaks });

  const state = (): ShowState => ({
    showId,
    segmentId,
    segmentIndex: 0,
    startedAt,
    revision: revision(),
    participation,
    scene: deps.deck ? 'challenge' : 'conversation',
    directionMuted,
    cohostMuted,
    held,
    holding,
  });
  const announce = () => deps.send({ type: 'show', state: state() });
  /** A manual override: everything queued at an older revision is dropped when it comes to be checked. */
  const override = () => {
    showRevision += 1;
  };

  const outcome = (p: Proposal, result: string, why?: string, extra: Record<string, unknown> = {}) => {
    const entry = {
      type: 'proposal',
      id: p.id,
      recipient: p.recipient,
      action: p.action.kind,
      ...(p.action.kind === 'cue' ? { text: p.action.cue.text } : p.action.kind === 'cohost-context' ? { text: p.action.text } : {}),
      revision: p.revision,
      because: p.because,
      outcome: result,
      ...(why ? { why } : {}),
      ...extra,
    };
    outcomes.push({ ...entry, at: now() });
    if (outcomes.length > OUTCOMES_KEPT) outcomesDropped += outcomes.splice(0, outcomes.length - OUTCOMES_KEPT).length;
    deps.keep(entry);
  };

  // ---------- Cues on the creator's monitor ----------

  const clearCue = (why: string) => {
    clearTimeout(showingTimer);
    if (!showing) return;
    // Gone before the trace is written: the session's log hands every entry back to observe(), which
    // would find the cue still showing and clear it again, without end (it crashed a recorded game).
    showing = null;
    deps.log({ type: 'trace', what: `the cue on the monitor went: ${why}` });
    deps.send({ type: 'direction', cue: null });
  };
  const pump = () => {
    if (!pending || closed) return;
    const p = pending;
    const why = checkNow(p);
    if (why) {
      pending = null;
      return outcome(p, 'dropped', why);
    }
    if (p.action.kind !== 'cue') return;
    const cue = p.action.cue;
    // One at a time, and not too often, unless the creator asked for this one; and never over a line of
    // theirs: it waits for a breath (its proposal still expires, so a moment that passes is dropped).
    if (!cue.requested && now() - cue.createdAt > CUE_FRESH_MS) {
      pending = null;
      return outcome(p, 'dropped', 'its moment passed before there was room for it');
    }
    if (!cue.requested && (showing || now() - lastShownAt < policy!.cues.minIntervalMs || creatorTalking())) return;
    pending = null;
    if (showing) clearCue('the creator asked for another');
    // A cue that waited for the breath is still given time to be read, within its own life.
    const life = policy!.cues.expireMs;
    if (cue.expiresAt - now() < Math.min(CUE_UP_AT_LEAST_MS, life)) cue.expiresAt = now() + Math.min(CUE_UP_AT_LEAST_MS, life);
    showing = cue;
    lastShownAt = now();
    deps.send({ type: 'direction', cue });
    outcome(p, 'shown');
    showingTimer = setTimeout(() => clearCue('it expired'), Math.max(0, cue.expiresAt - now()));
    showingTimer.unref?.();
  };
  const place = (p: Proposal) => {
    if (pending && RANK[pending.priority] > RANK[p.priority]) return outcome(p, 'dropped', 'a more important cue was waiting');
    if (pending) outcome(pending, 'dropped', 'a newer cue took its place');
    pending = p;
    pump();
  };
  /** Reword a cue with the quick model if there is one; the planned words if it is slow, fails, or says too much. */
  const reworded = async (p: Proposal & { action: { kind: 'cue' } }): Promise<Proposal> => {
    if (!deps.think) return p;
    const planned = p.action.cue.text;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), deps.thinkMs ?? 2500);
      timer.unref?.();
    });
    const said = await Promise.race([deps.think(REWORD, `Cue: ${planned}\nWhy: ${p.action.cue.context ?? ''}`).catch(() => null), late]);
    clearTimeout(timer);
    const text = (said ?? '').replace(/^["'\s]+|["'\s.]+$/g, '').replace(/\s+/g, ' ');
    const fits = text && words(text) >= CUE_WORDS.least && words(text) <= CUE_WORDS.most && !leaks(text, p.knowledge);
    deps.log({ type: 'trace', what: fits ? `a cue was reworded: "${planned}" as "${text}"` : `a cue keeps its planned words: "${planned}"${said === null ? ' (no rewording in time)' : ''}` });
    return fits ? { ...p, action: { kind: 'cue', cue: { ...p.action.cue, text } } } : p;
  };

  // ---------- Proposals ----------

  const receive = (p: Proposal) => {
    const why = checkNow(p);
    if (why) return outcome(p, 'dropped', why);
    switch (p.action.kind) {
      case 'cue': {
        const asked = generation;
        const cueing = p as Proposal & { action: { kind: 'cue' } };
        if (!deps.think) return place(cueing);
        void reworded(cueing).then((ready) => {
          // A mute while it was being worded stops it, whatever it says.
          if (asked !== generation || closed) return outcome(ready, 'dropped', 'direction was muted while it was being prepared');
          place(ready);
        });
        return;
      }
      case 'cohost-context': {
        // (Checked again as it goes: it is handed over at once, but the check is the same either way.)
        const late = checkNow(p);
        if (late) return outcome(p, 'dropped', late);
        deps.aside(p.action.text, 'producer-context');
        return outcome(p, 'given');
      }
      case 'mark':
        addMarker({ ...p.action.marker }, false);
        return outcome(p, 'marked');
      default:
        return outcome(p, 'refused', 'not something the producer may do here');
    }
  };
  const director: Director | null = production && deps.deck
    ? (deps.createDirector ?? createDirector)({ brief: production.brief, policy: production.policy, deck: deps.deck, showId, segmentId, revision, state: board, quietFor: deps.quietFor, now, ref: (entry) => (typeof entry.seq === 'number' ? `${deps.connectionId}#${entry.seq}` : null) })
    : null;
  /** Ask the director something; if it fails it is switched off for the session, and the round carries on. */
  const ask = (what: string, fn: (d: Director) => Proposal[]) => {
    if (!director || directorDown || closed) return;
    let made: Proposal[] = [];
    try {
      made = fn(director);
    } catch (err) {
      directorDown = true;
      pending = null;
      clearCue('the producer stopped');
      const detail = `The producer stopped (${what}): ${err instanceof Error ? err.message : String(err)}. The game and the recording carry on without direction.`;
      deps.log({ type: 'trace', what: detail });
      deps.send({ type: 'health', health: { component: 'producer', state: 'down', detail, at: now() } });
      return;
    }
    for (const p of made) receive(p);
  };

  const ticker = director ? setInterval(() => {
    // The cue on the monitor was about a moment that has passed.
    if (showing && showing.revision !== revision()) clearCue('the board moved on');
    ask('tick', (d) => (directionMuted ? [] : d.tick()));
    pump();
  }, 1000) : undefined;
  ticker?.unref?.();

  // ---------- Markers ----------

  const sessionSec = (at: number) => (project ? Math.round((at - project.startedAt) / 10) / 100 : null);
  function addMarker(marker: EditorialMarker, tell: boolean) {
    markers.push(marker);
    deps.keep({ type: 'marker', marker, atSessionSec: sessionSec(marker.at) });
    if (tell) deps.send({ type: 'marker', marker });
  }
  /**
   * A mute or unmute, kept the way a creator's marker is: on the session clock in the log and the
   * recording (so the composed events carry it), and in editorial.json. The edit could not otherwise tell
   * a stretch where the cohost was silenced, or direction was off, from one where it simply had nothing to say.
   */
  const noteMute = (what: 'direction' | 'cohost', muted: boolean) => {
    const at = now();
    mutes.push({ what, muted, at });
    deps.keep({ type: 'mute', what, muted, at, atSessionSec: sessionSec(at) });
  };
  const exclusions = () => {
    const out: { from: number; to: number | null; startId: string; endId: string | null }[] = [];
    let open: EditorialMarker | null = null;
    for (const marker of [...markers].sort((a, b) => a.at - b.at)) {
      if (marker.kind === 'exclude-start' && !open) open = marker;
      else if (marker.kind === 'exclude-end' && open) {
        out.push({ from: open.at, to: marker.at, startId: open.id, endId: marker.id });
        open = null;
      }
    }
    // Started and never ended: left out to the end of the session.
    if (open) out.push({ from: open.at, to: null, startId: open.id, endId: null });
    return out;
  };

  // ---------- Participation ----------

  const invites = (text: string) => {
    const name = deps.cohostName.trim().toLowerCase();
    const said = text.toLowerCase();
    return (!!name && new RegExp(`\\b${name.replace(/[^a-z0-9]+/g, '\\W*')}\\b`).test(said)) || (/\?["')\]]*\s*$/.test(text.trim()) && /\byou\b/.test(said));
  };
  const invitedNow = () => !!theirLine && now() - theirLine.at <= INVITE_HOLDS_MS && invites(theirLine.text);
  /** Whether it may be asked for a line it was not asked for by them: a game's cue, a nudge. */
  const mayBeAsked = () => !cohostMuted && (participation === 'active' || participation === 'occasional' || (participation === 'listening' && invitedNow()));
  /** Whether it may answer this, said to it. */
  const mayAnswer = (text?: string) => !cohostMuted && participation !== 'offstage' && (participation !== 'listening' || (text !== undefined ? invites(text) : invitedNow()));

  const observeOne = (entry: Record<string, unknown>): void => {
      if (closed || typeof entry.type !== 'string' || OWN.has(entry.type) || entry.from === 'creator' && entry.type !== 'text') return;

      if (entry.type === 'you-text' || entry.type === 'text') theirLine = { text: String(entry.text ?? ''), at: now() };
      if (entry.type === 'you-start') talkOpenAt = now();
      if (entry.type === 'you-stop' || entry.type === 'you-text' || entry.type === 'ears-heard') {
        talkOpenAt = null;
        hearingAt = -Infinity;
        lastSoundAt = now();
      }
      if (entry.type === 'ears-hearing' && String(entry.text ?? '').trim()) hearingAt = lastSoundAt = now();
      if (entry.type === 'cohost-said' && String(entry.text ?? '').trim()) itSpokeAt = now();
      // (The ledger is kept for a production only: an ordinary session's recording stays as it was.)
      let added: LedgerEntry[] = [];
      if (production) {
        try {
          added = ledger.observe(entry, now());
        } catch (err) {
          deps.log({ type: 'trace', what: `the ledger could not read an entry: ${err instanceof Error ? err.message : String(err)}` });
        }
      }
      for (const one of added) deps.keep({ type: 'ledger', entry: one });
      if (keeper && keeper.observe(entry, added) && !storyTimer) {
        storyTimer = setTimeout(() => void saveStory(), STORY_SAVE_MS);
        storyTimer.unref?.();
      }
      if (showing && showing.revision !== revision()) clearCue('the board moved on');
      if (!directionMuted) ask('observe', (d) => d.observe(entry, added));
      pump();
    };

  /** Inside observe(): a line it writes on its own account comes straight back here, and is not news to it. */
  let observing = false;
  return {
    observe(entry) {
      if (observing) return;
      observing = true;
      try {
        observeOne(entry);
      } finally {
        observing = false;
      }
    },    command(command) {
      switch (command.type) {
        case 'direction-dismiss':
          if (showing && showing.id === command.id) {
            outcomes.push({ type: 'proposal', id: command.id, outcome: 'dismissed', at: now() });
            clearCue('the creator dismissed it');
          }
          return true;
        case 'direction-mute': {
          const was = directionMuted;
          directionMuted = command.on === true;
          // (Only a change is noted: a second press of the same button changes nothing the edit needs.)
          if (directionMuted !== was) noteMute('direction', directionMuted);
          if (directionMuted) {
            // Everything stops at once: the cue up, the one waiting, and any still being worded.
            generation += 1;
            if (pending) outcome(pending, 'dropped', 'direction was muted');
            pending = null;
            clearCue('direction was muted');
            // Context handed to the cohost and not yet delivered is taken back (an aside with no text removes its name).
            if (director) deps.aside('', 'producer-context');
          }
          override();
          announce();
          return true;
        }
        case 'direction-request':
          if (!director) deps.send({ type: 'producer', text: 'There is no producer on this session to ask: start it under a preset or a brief.' });
          else if (directionMuted) deps.send({ type: 'producer', text: 'Direction is muted. Unmute it to get a suggestion.' });
          else if (directorDown) deps.send({ type: 'producer', text: 'The producer stopped earlier in this session; the game carries on without it.' });
          else ask('request', (d) => d.request(ledger.entries()));
          return true;
        case 'cohost-mute': {
          const was = cohostMuted;
          cohostMuted = command.on === true;
          if (cohostMuted !== was) noteMute('cohost', cohostMuted);
          // Whatever it is saying stops now; whatever it was about to say is never asked for.
          if (cohostMuted) deps.cutCohost();
          override();
          deps.keep({ type: 'participation', mode: participation, cohostMuted });
          announce();
          return true;
        }
        case 'participation':
          if (!PARTICIPATIONS.includes(command.mode)) return true;
          // Told what it already is (the show says how the cohost takes part as a connection joins): no override.
          if (command.mode === participation) return true;
          participation = command.mode;
          parts.push({ at: now(), mode: participation });
          override();
          deps.keep({ type: 'participation', mode: participation, cohostMuted });
          announce();
          return true;
        case 'hold':
          held = command.on === true;
          if (!held && holding) {
            holding = false;
            deps.send({ type: 'producer', text: 'Carrying on.' });
          }
          override();
          deps.keep({ type: 'hold', on: held });
          announce();
          return true;
        case 'mark': {
          if (!MARKS_BY_CREATOR.has(command.kind)) return true;
          const t = now();
          const at = Number.isFinite(command.atEpochMs) && Math.abs(t - command.atEpochMs) < MARK_CLOCK_SLACK_MS ? command.atEpochMs : t;
          const note = typeof command.note === 'string' && command.note.trim() ? command.note.trim().slice(0, 200) : undefined;
          addMarker({ id: `k${++marksMade}`, kind: command.kind, at, by: 'creator', ...(note ? { note } : {}) }, true);
          return true;
        }
        case 'game':
          // Their hand on the controls: whatever the producer queued before it is out of date.
          override();
          return false;
        default:
          return false;
      }
    },
    guard(cohost) {
      return new Proxy(cohost, {
        get(target, prop) {
          const value = Reflect.get(target, prop, target) as unknown;
          if (typeof value !== 'function') return value;
          switch (prop) {
            case 'note':
              // A note that asks for a line asks only when it may; otherwise it still goes in as context.
              return (...args: unknown[]) => {
                // (Passed on exactly as given, but for the one flag.)
                if (args[1] === true && !mayBeAsked()) args[1] = false;
                return (target.note as (...a: unknown[]) => void)(...args);
              };
            case 'interject':
              return (text: string) => (mayBeAsked() && participation === 'active' ? target.interject(text) : target.note(text, false));
            case 'sayNow':
              return (line: string, after?: string, then?: string) => (mayAnswer(after) ? target.sayNow!(line, after, then) : false);
            case 'heard':
              return (text: string, answer?: boolean) => (answer !== false && !mayAnswer(text) ? target.heard!(text, false) : target.heard!(text, answer));
            case 'sendText':
              return (text: string) => (mayAnswer(text) ? target.sendText(text) : target.note(`They said, not to you: "${text.slice(0, 300)}"`, false));
            case 'unheard':
              // (True is "it had heard after all": nothing more is done to have it answered.)
              return (text: string) => (mayAnswer(text) ? target.unheard!(text) : true);
            default:
              return (value as (...a: unknown[]) => unknown).bind(target);
          }
        },
      });
    },
    drops(event) {
      if (event.type === 'cohost-start') {
        // A reply begins: heard only if it may be. One that may not is never played, recorded or
        // shown, and the voice is told nothing of it was heard.
        const blocked = cohostMuted || participation === 'offstage' || (participation === 'listening' && !invitedNow());
        dropping = blocked ? event.reply : null;
        if (blocked) deps.keep({ type: 'held-back', reply: event.reply, why: cohostMuted ? 'muted' : participation });
        return blocked;
      }
      if (event.type === 'cohost-text') return dropping !== null;
      if (event.type === 'cohost-done') {
        const was = dropping !== null;
        dropping = null;
        return was;
      }
      return false;
    },
    withholds(event) {
      if (event.type === 'cohost-start') {
        // (Taken offstage while it waited is the same: it was not to be heard.)
        withholding = cohostMuted || participation === 'offstage' ? event.reply : null;
        if (withholding !== null) deps.keep({ type: 'held-back', reply: event.reply, why: cohostMuted ? 'muted' : participation });
        return withholding !== null;
      }
      if (event.type === 'cohost-text') return withholding !== null;
      if (event.type === 'cohost-done') {
        const was = withholding !== null;
        withholding = null;
        return was;
      }
      return false;
    },
    audible: () => !cohostMuted && dropping === null && withholding === null,
    mayStartItself: () => {
      if (cohostMuted) return false;
      if (participation === 'active') return true;
      if (participation === 'occasional') return now() - itSpokeAt >= OCCASIONAL_QUIET_MS;
      return false;
    },
    mayReact: () => !cohostMuted && (participation === 'active' || participation === 'occasional'),
    ticks() {
      if (!held) return true;
      if (holding) return false;
      const at = board() as { format?: string; phase?: string } | null;
      if (!at?.phase || (BOUNDARY[at.format ?? ''] ?? BOUNDARY_ELSE).has(at.phase)) {
        holding = true;
        deps.keep({ type: 'hold', on: true, at: at?.phase ?? null });
        deps.send({ type: 'producer', text: 'Holding here. Nothing new comes up until you carry on.' });
        announce();
        return false;
      }
      return true;
    },
    forCohost(text) {
      if (!policy || !deps.deck) return text;
      return forRecipient(text, deps.deck, policy.knowledge.cohost, revealedOf(board(), deps.deck)).kept;
    },
    storyForCohost() {
      if (!keeper) return '';
      const told = storyText(keeper.story());
      if (!told) return '';
      // The story was written about earlier games, and this one may deal the same things: checked
      // against this deck at the cohost's level, or as blind when no production says (a show's segment
      // of an ordinary game must not hand it what a retake of the same deck is about to deal).
      const kept = deps.deck ? forRecipient(told, deps.deck, policy?.knowledge.cohost ?? 'blind', revealedOf(board(), deps.deck)).kept : told;
      return contextBlock('show', kept);
    },
    attach(dir, startedAtEpochMs) {
      project ??= { dir, startedAt: startedAtEpochMs };
      if (production) announce();
    },
    state,
    ledger: () => ledger.entries(),
    markers: () => markers.slice(),
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(ticker);
      clearTimeout(showingTimer);
      pending = null;
      if (keeper) await saveStory();
      // An ordinary session gets the file only if the creator marked or muted something in it.
      if (!project || (!production && !markers.length && !mutes.length)) return;
      const record = {
        v: 1,
        connectionId: deps.connectionId,
        showId,
        segmentId,
        recordingStartedAt: new Date(project.startedAt).toISOString(),
        preset: policy?.preset ?? null,
        about: '`observed` is what the events show; `interpretation` is the producer\'s reading of it, never a fact. Times are epoch ms; `atSec` is on the session clock (camera start).',
        ledger: ledger.entries().map((entry) => ({ ...entry, atSec: sessionSec(entry.at) })),
        markers: markers.map((marker) => ({ ...marker, atSec: sessionSec(marker.at) })),
        exclusions: exclusions().map((one) => ({ ...one, fromSec: sessionSec(one.from), toSec: one.to === null ? null : sessionSec(one.to) })),
        direction: outcomes,
        ...(outcomesDropped ? { directionDropped: outcomesDropped } : {}),
        participation: parts,
        mutes: mutes.map((one) => ({ ...one, atSec: sessionSec(one.at) })),
      };
      const file = path.join(project.dir, 'editorial.json');
      const part = `${file}.${randomBytes(3).toString('hex')}.part`;
      await fsp.writeFile(part, JSON.stringify(record, null, 2));
      await fsp.rename(part, file);
    },
  };
}
