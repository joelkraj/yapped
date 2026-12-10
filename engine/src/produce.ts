import { studioFree } from './live/open.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { ContentKind, Timeline } from '@yapped/shared';
import { getChannel, sessionInfo } from './channels.js';
import { projectsDir, repoRoot } from './config.js';
import { autopost } from './autopilot.js';
import { pairFacts, type PairRecord } from './cohost/pair-store.js';
import { draftCaptions } from './posting.js';
import { cardStake, factsForSession, pairStakeOn, wordsAtProduce } from './publish/pair-words.js';
import { checkPackaging, LeftOutError, leftOut, readEditorial, subtract, type Editorial } from './editing/evidence.js';
import { referencedEdits } from './editing/references.js';
import { editorialReasons, rejections, type Rejections } from './editing/review.js';
import { hashFile, mediaIdentity, outputOf, sha256, stageKey, Stages } from './editing/stages.js';
import { isLong, longConfig } from './editing/long-index.js';
import { LONG_DIR, longOutputs, pickLong, reviewQueue, writeQueue } from './editing/long.js';
import { realChooser, type WindowChooser } from './editing/long-select.js';
import { renderSegment } from './editing/long-segments.js';
import { cameraWasOff, lookAtCamera, makeEpisode, type Episode } from './episode.js';
import { notify } from './push.js';
import { UserError } from './http-util.js';
import { getLlm, spending, type Tally } from './llm/llm.js';
import { buildEdit, editStyle, type BuiltEdit, type SessionEvent } from './render/autoedit.js';
import { pickMoments, PICKER_MODEL, sessionUnits, soloVerdict, STRATEGY_SEC, type Moment, type ShortStrategy, type Unit } from './render/moments.js';
import { renderShort, trueFallback, type Layout } from './render/layout.js';
import { challengeIn, challengesOf, challengeStrategy, formatOf, hasRuleBuiltShort, playedBy, playedFromLines, tightGameMoment, turnMoments, WHOLE_GAME_RULES, wholeGameMoments, withContext, type Challenge, type PairWords } from './render/whole-game.js';
import { SESSION } from './shorts.js';

/** The picked moments with the context they are built with (see withContext), as a record. */
export const IN_CONTEXT_FILE = path.join('production', 'moments-in-context.json');

/**
 * Turning a recorded session into ranked, rendered Shorts, with nobody asking.
 *
 * It starts by itself when a live session is saved, and can be started again by hand or by an agent.
 * One session is worked on at a time: rendering uses the whole machine. Where it has got to is kept in
 * the session's own produce.json, so the studio can show it and a restart does not lose it.
 *
 * Each step is a stage with a durable record (see editing/stages.ts, kept in `production/stages.json`):
 * what it read, what it was made with, and what it wrote. A restart does again only the stages that did
 * not finish or whose inputs changed. One Short failing to build or render is written on that Short's
 * stage and the rest carry on. A new revision of an edit that a post names is written beside it under a
 * new edit id (`<candidate>-r<n>`), never over it.
 */

export interface ProducedShort {
  /** The edit id: where its decision (`edits/<id>.json`) and its video (`edits/<id>/`) are. */
  id: string;
  title: string;
  /** 1 is the one to post first. */
  rank: number;
  /** What the rank is made from: the reviewer's marks out of ten, plus a little for lines the audio marks hot. */
  score: number;
  why: string;
  rendered: boolean;
  /** What the video is, for the publishing policy: a moment, or a whole game (a complete challenge). */
  kind?: ContentKind;
  /** The picker's id for it, which stays the same when a later revision gets an edit id of its own. */
  candidate?: string;
  /** 1 for the first cut of it; more when its transcript or edit decision changed and it was made again. */
  revision?: number;
  /** The edit this revision was made beside, because a post names that one. */
  previous?: string;
  /** Why it could not be built or rendered. The other Shorts are made all the same. */
  error?: string;
  /** The layout it was rendered in, and why it is not the studio when it is not. */
  layout?: Layout;
  fellBack?: string;
  /**
   * Not good enough to offer: a picked moment under the high bar for a solo Short (see soloVerdict in
   * render/moments.ts), or a cut with a technical fault. Since 2026-12-07 (Joel: "Don't offer below-bar
   * picks") such a Short is held: never built (or, for a technical fault found once built, never rendered),
   * never listed, offered or autoposted, and kept here only as the record, with `why`. A long recording's
   * Shorts are long-form's and are still made, for its review queue.
   */
  belowBar?: boolean;
  /** Held below the bar: in the record only, with the reason in `why`. */
  held?: boolean;
  /** Why it is below the bar, technical (measured in the file) and editorial (the reviewer's, and packaging) apart. */
  rejected?: Rejections;
  /** The title the picker wrote, when it asserted something the evidence does not show and was replaced. */
  titleWas?: string;
  /**
   * A game kept whole: the whole game, a part of it, or a whole round, card or list. These are the session's
   * Shorts first (2026-12-07: the game is the Short), ranked before any moment, never capped by the channel's
   * Shorts-per-session count, and posted by autopilot, parts in order, where the show's profile lets its
   * autopilot post whole games (see autopilot.ts).
   */
  whole?: boolean;
  /** A game or round too long for one Short is cut into parts of whole items: this is part `part` of `parts`. */
  part?: number;
  parts?: number;
  /** Which of the three kinds of Short it is (see ShortStrategy in render/moments.ts), checked against the game's record. */
  strategy?: ShortStrategy;
  /** How long it plays: the edit's cuts once it is built, the planned beats before. */
  playedSec?: number;
  /** Why it is the kind it is when that is not what was asked for, or why it runs outside its kind's usual length. */
  strategyNote?: string;
  /** What the cohost was reminded of from earlier sessions inside this Short, so its views can be compared with the rest. */
  memories?: string[];
  /** Where in a long show it was found: its segment and the windows that proposed it. */
  source?: { segmentId: string; windows: string[] };
  /** Other candidates of the show that are mostly the same exchange (see editing/lineage.ts). */
  sameExchangeAs?: { id: string; share: number }[];
}

export interface Production {
  status: 'waiting' | 'working' | 'done' | 'failed';
  /** What it is doing now, in plain words. */
  step: string;
  channel: string;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  shorts: ProducedShort[];
  /** The full-length video of the whole game, if it could be made. */
  episode?: { title: string; durationSec: number; kind?: 'episode'; /** What a person should know before posting it (the camera was off, say). */ warnings?: string[] };
  /** What the language models cost for this session's edit. Voice and transcription are not counted yet. */
  spend: Tally;
  /** Stages taken as they were from an earlier run instead of being done again. */
  reused?: string[];
  /**
   * A long recording (a show, or a long session) is chosen a window at a time and has a review queue,
   * archive chapters and segment videos instead of one full episode. Paths are inside the project.
   */
  long?: {
    showId: string | null;
    segments: number;
    windows: number;
    /** Windows read this run, and windows whose earlier choice was kept because nothing in them changed. */
    windowsRead: number;
    windowsReused: number;
    queue: string;
    chapters: string;
    /** Segment videos offered, and those rendered. */
    segmentsOffered: number;
    segmentsRendered: number;
    /** Set when nothing is offered, with the plain reason. */
    nothing?: string;
    /** Windows the model could not read this time. They are read again on the next run; the others are not. */
    windowsFailed?: number;
  };
}

/**
 * Sessions shorter than this are tests, not shows. (It was ninety seconds, and a whole five-item ranking
 * played in eighty-eight, which is the length of the Shorts this is all measured against, was refused.)
 */
const MIN_SESSION_SEC = 45;

/**
 * The versions of the code each stage runs. Change one when a change to that code should make finished
 * work be done again; leave it when old results are still good.
 */
// (edit 4 and episode 5, 6 Dec: captions take their words through tidyWords, so an edit or episode made
// before still says "a bit 3" or carries a reply's "•"; select is left: what it picks is not changed by
// a caption's text.)
// (edit 5, 7 Dec: the game pacing is the default, words are padded and sentences finished, and a picked
// moment is one stretch with its context (withContext), so every edit is built again. select is left on
// purpose: raising it would ask the picker again, a paid call, for every stored session; what changes in a
// moment is made after it, from the stored picks.)
// (edit 6, 7 Dec review: a Short does not open on a finished line said just before it, or on another
// speaker's line over before its first word, and a pick opening on a guess gets the question before it.)
// (render 3, 7 Dec: the studio layout needs nine frames in ten seated and the stricter cut-out limits, so a
// stored studio render is judged again; speaker when in doubt, Joel: "speaker layout over floating head".)
export const STAGE_VERSIONS = { select: '1', edit: '6', render: '3', episode: '5', segment: '2' } as const;

const fileOf = (sessionId: string) => path.join(projectsDir, sessionId, 'produce.json');

export async function productionOf(sessionId: string): Promise<Production | null> {
  try {
    return JSON.parse(await fsp.readFile(fileOf(sessionId), 'utf8')) as Production;
  } catch {
    return null;
  }
}

async function write(sessionId: string, production: Production) {
  const temp = `${fileOf(sessionId)}.tmp`;
  await fsp.writeFile(temp, JSON.stringify(production, null, 2));
  await fsp.rename(temp, fileOf(sessionId));
}

/** Best first: the reviewer's marks, nudged up by lines where the audio and the game agree something happened. */
export function scoreOf(moment: Pick<Moment, 'review' | 'hot' | 'marked'>): number {
  const r = moment.review;
  const marks = r ? (r.hook + r.payoff + r.clarity + r.conflict) / 4 : 5;
  // Something the creator marked while recording counts like a line the audio marks hot, once.
  return Math.round((marks + Math.min(moment.hot ?? 0, 2) * 0.5 + (moment.marked ? 0.5 : 0)) * 100) / 100;
}

/** How the whole-game stage notes that it failed (not that there was no game), so nothing of the game made before is put aside. */
const NO_WHOLE = 'No whole-game Short: ';
const NO_ROUNDS = 'No rounds or lists: ';

/** What a candidate is, for the publishing policy. A whole game, or one Who Am I card played whole, is a complete challenge. */
export const kindOf = (moment: Pick<Moment, 'whole'>): ContentKind => (moment.whole ? 'whole-game' : 'moment');

const LABEL: Record<ShortStrategy, string> = { moment: 'moment', 'complete-challenge': 'complete challenge', 'extended-challenge': 'extended challenge' };

/**
 * Which of the three kinds a Short is, from the game's record and how long it plays, never from what it was
 * hoped to be: a cut is a challenge only when it holds a round, list or game from its start to its result
 * (challengeIn), and an unfinished game is never a complete one. What the picker or the rules said is kept
 * in the note when the record does not bear it out, and so is a length outside the kind's usual band
 * (targets are never a reason to cut a payoff, so a cut may run outside it).
 */
export function strategyOf(moment: Pick<Moment, 'beats' | 'strategy' | 'complete' | 'whole'>, challenges: Challenge[], playedSec: number): { strategy: ShortStrategy; note?: string } {
  const notes: string[] = [];
  let strategy: ShortStrategy;
  if (moment.whole && moment.complete !== undefined) {
    strategy = challengeStrategy(playedSec, moment.complete);
    if (!moment.complete) notes.push('the game stopped before its result, so it is not a complete challenge');
  } else {
    const held = challengeIn(moment.beats, challenges);
    strategy = held ? challengeStrategy(playedSec, true) : 'moment';
    if (!held && moment.strategy && moment.strategy !== 'moment') notes.push(`picked as a ${LABEL[moment.strategy]}, but it does not hold a round from its start to its result, so it is a moment`);
  }
  const band = STRATEGY_SEC[strategy];
  if (playedSec < band.fromSec - 0.5 || playedSec > band.toSec + 0.5) notes.push(`it plays ${Math.round(playedSec)} s, outside the ${band.fromSec} to ${band.toSec} s of a ${LABEL[strategy]}`);
  return { strategy, ...(notes.length ? { note: notes.join('; ') } : {}) };
}

/** The work produce() hands out, replaceable so tests can run it without models, a GPU or ffmpeg. */
export interface ProduceSteps {
  pick: typeof pickMoments;
  /** The whole game as Shorts: one, or its parts in order (see wholeGameMoments). A single Moment is taken as one. */
  whole: (projectDir: string, timeline: Timeline, names: { creator: string; cohost: string }, measure?: Parameters<typeof wholeGameMoments>[3], notes?: string[], pair?: PairWords) => Promise<Moment | Moment[] | null>;
  turns: typeof turnMoments;
  /** The complete challenge beside a whole game that plays past 100 s (see tightGameMoment). */
  tight: typeof tightGameMoment;
  build: typeof buildEdit;
  render: typeof renderShort;
  episode: (sessionId: string, log: (line: string) => void) => Promise<Episode>;
  /** The edit ids of this session that a publication plan, an asset or an old post names. */
  references: (sessionId: string) => Promise<Set<string>>;
  /** Whether a language model is set up, which decides what the picker can do. */
  hasModel: () => boolean;
  /** What reads a long recording's windows (see editing/long-select.ts); null with no model. */
  windowChooser: () => { choose: WindowChooser; chooser: string } | null;
  renderSegment: typeof renderSegment;
  /** The record between the creator and this cohost (cohost/pair-store.ts), or null when it cannot be read. */
  pair: (persona: string) => Promise<PairRecord | null>;
  /** Draft and keep a produced Short's words (posting.ts draftCaptions), so its review card has them. */
  words: (sessionId: string, editId: string) => Promise<unknown>;
}

const realSteps: ProduceSteps = {
  pick: pickMoments,
  whole: wholeGameMoments,
  turns: turnMoments,
  tight: tightGameMoment,
  build: buildEdit,
  render: renderShort,
  episode: makeEpisode,
  references: async (sessionId) => (await referencedEdits(projectsDir, sessionId)).edits,
  hasModel: () => !!getLlm(),
  windowChooser: realChooser,
  renderSegment,
  pair: (persona) =>
    pairFacts(persona).catch((err: unknown) => {
      console.warn(`[produce] the record between the two could not be read, so no Short carries a line from it: ${errorOf(err)}`);
      return null;
    }),
  words: (sessionId, editId) => draftCaptions(sessionId, editId),
};

export interface ProduceOptions {
  count?: number;
  creator?: string;
  render?: boolean;
  log?: (line: string) => void;
  /** Choose the Shorts again even if the last choice is still good: "cut it again" on a finished session. */
  fresh?: boolean;
  steps?: Partial<ProduceSteps>;
}

interface Candidate {
  moment: Moment;
  score: number;
  kind: ContentKind;
}

/** Whether the 85 s fast cut of a long game is made beside the whole game: YAPPED_FAST_CUT=on (off by default since 2026-12-07). */
const fastCut = () => process.env.YAPPED_FAST_CUT === 'on';

const errorOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function readEvents(projectDir: string, timeline: Timeline): Promise<SessionEvent[]> {
  try {
    return (await fsp.readFile(path.join(projectDir, timeline.events ?? 'events/session.jsonl'), 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as SessionEvent);
  } catch {
    return [];
  }
}

/**
 * Why a session has no Shorts, said as it is. "Nothing in this session was worth a Short" is the answer
 * only when a model looked and chose nothing; with no model key nothing was picked at all, and a game
 * with no Short made by rule (or one that stopped too early) has no whole game to offer. (2026-12-05: 7
 * sessions said "nothing worth a Short" for want of a key, or for a format the rules do not cut.)
 */
// (The renderer's reason for the speaker layout is made true where it is given: see trueFallback.)
export { trueFallback };

export function noShorts(hasModel: boolean, events: SessionEvent[], wholeNotes: string[] = []): string {
  type Game = SessionEvent & { format?: string; guesser?: unknown; style?: string };
  const game = (events as Game[]).filter((event) => event.type === 'game' && typeof formatOf(event) === 'string');
  const formats = [...new Set(game.map((event) => formatOf(event)!))];
  const turns = game.some((event) => event.format === 'who-am-i' && (event.guesser || event.style === 'turns'));
  const failed = wholeNotes.find((note) => note.startsWith('No whole-game Short'));
  // A round longer than a Short, said as such (see turnMoments).
  const long = wholeNotes.filter((note) => /longer than a Short/.test(note));
  const finished = challengesOf(events).some((c) => c.resultSec !== null);
  const whole = failed
    ? `the whole game could not be cut (${failed.replace(/^No whole-game Short: /, '')})`
    : !formats.length
      ? null
      : formats.some((format) => hasRuleBuiltShort(format, turns))
        ? long.length
          ? long.join('; ')
          : `the ${formats.join(' / ')} game stopped too early, or had too little in it, to be cut whole`
        : `a ${formats.join(' / ')} game has no Short made by rule, only ones a model picks${finished ? '' : ', and this one never reached a result, so it has no complete challenge in it'}`;
  if (hasModel) return whole ? `Nothing in this session was worth a Short: the picker chose none, and ${whole}` : 'Nothing in this session was worth a Short';
  return `No Shorts: there is no model key, so no moments were picked${whole ? `, and ${whole}` : ''}`;
}

/** Pick, build, render and rank one session's Shorts. */
export async function produce(sessionId: string, options: ProduceOptions = {}): Promise<Production> {
  if (!SESSION.test(sessionId) || sessionId.startsWith('_')) throw new UserError('That is not a session.');
  const steps: ProduceSteps = { ...realSteps, ...options.steps };
  const projectDir = path.join(projectsDir, sessionId);
  const log = options.log ?? (() => undefined);
  let timeline: Timeline;
  try {
    timeline = JSON.parse(await fsp.readFile(path.join(projectDir, 'timeline.json'), 'utf8')) as Timeline;
  } catch {
    throw new UserError('That session has no recording to edit.', 404);
  }
  const info = await sessionInfo(projectDir);
  const channel = await getChannel(info.channel);
  const persona = info.persona ?? channel.persona;
  const avatarDir = path.join(repoRoot, 'personas', `${persona}-avatar`);
  const names = { creator: options.creator ?? info.creator ?? channel.creator, cohost: persona[0]!.toUpperCase() + persona.slice(1) };
  // One true line about the two of them for each opening card: the score going into this session's game,
  // as of this session, so an old edit's card never changes (publish/pair-words.ts cardStake). None for a
  // test recording, with the switches off, or before two games count.
  const pairRecord = pairStakeOn() && !info.test ? await steps.pair(persona) : null;
  const pair = { line: cardStake({ record: pairRecord, sessionId, ...(info.test ? { test: true } : {}) }), facts: factsForSession(pairRecord, sessionId, { ...(info.test ? { test: true } : {}) }) };

  // What the last run made, read before this run writes over it: its below-bar Shorts are put aside below.
  const before = await productionOf(sessionId);
  const production: Production = { status: 'working', step: 'Reading the session', channel: channel.id, startedAt: new Date().toISOString(), shorts: [], spend: { usd: 0, calls: 0, unpriced: 0 } };
  const reused: string[] = [];
  const at = async (step: string) => {
    production.step = step;
    log(step);
    if (reused.length) production.reused = [...reused];
    await write(sessionId, production);
  };

  try {
    await at('Reading the session');
    if (timeline.durationSec < MIN_SESSION_SEC) throw new UserError(`Too short to cut (${Math.round(timeline.durationSec)} seconds).`);
    const stages = await Stages.open(projectDir);
    // The opening title is the game's own name, from the deck that was played.
    const deckDir = path.join(projectDir, 'deck');
    const deckFile = fs.existsSync(deckDir) ? fs.readdirSync(deckDir).find((name) => name.endsWith('.json')) : undefined;
    const deckTitle = deckFile ? ((JSON.parse(await fsp.readFile(path.join(deckDir, deckFile), 'utf8')) as { title?: string }).title ?? '') : '';

    // What every stage reads, by hash. The transcript is made by the first stage that needs it, so it is
    // read again after that stage has run.
    const track = (id: string) => timeline.tracks.find((t) => t.id === id);
    const source = sha256((await Promise.all(['creator-cam', 'creator-mic', 'cohost-voice'].map(async (id) => `${id}:${track(id) ? await mediaIdentity(path.join(projectDir, track(id)!.file)) : 'none'}`))).join('|'));
    // editorial.json (the creator's marks and leave-outs, and the ledger) only when there is one, so a
    // session recorded without it keeps the stages it already finished.
    const editorialFile = path.join(projectDir, 'editorial.json');
    const sessionInputs = async () => ({
      ...(fs.existsSync(editorialFile) ? { editorial: await hashFile(editorialFile) } : {}),
      transcript: await hashFile(path.join(projectDir, 'events', 'words.json')),
      events: await hashFile(path.join(projectDir, timeline.events ?? 'events/session.jsonl')),
      timeline: await hashFile(path.join(projectDir, 'timeline.json')),
      deck: deckFile ? await hashFile(path.join(deckDir, deckFile)) : 'none',
      source,
    });
    const model = steps.hasModel() ? PICKER_MODEL : 'none';
    // A show, or a session long enough, is chosen a window at a time: never one prompt over hours of talk.
    const long = isLong(await readEvents(projectDir, timeline), timeline.durationSec);
    const windows = longConfig();

    // 1. Choosing. The moments (a model's choice) and the whole game (the game's own record, with a model's
    // help when there is one) are kept apart, so one failing does not lose or redo the other.
    const select = async (id: string, label: string, config: Record<string, string | number | boolean>, choose: () => Promise<{ candidates: Candidate[]; notes: string[]; incomplete?: string }>): Promise<Candidate[]> => {
      const file = path.join(projectDir, 'production', `candidates-${id.split(':')[1]}.json`);
      const inputs = await sessionInputs();
      const was = !options.fresh && stages.usable(id, stageKey(inputs, config));
      if (was) {
        reused.push(id);
        return JSON.parse(await fsp.readFile(file, 'utf8')) as Candidate[];
      }
      await at(label);
      await stages.begin(id, { kind: 'select', inputs, config });
      let got: Awaited<ReturnType<typeof choose>>;
      try {
        got = await choose();
      } catch (err) {
        await stages.failed(id, err);
        log(`${label} failed: ${errorOf(err)}`);
        return [];
      }
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(file, JSON.stringify(got.candidates, null, 2));
      // A choice with parts missing (windows the model could not read) is kept and used, but under an
      // input the next run does not have, so the next run chooses again; the windows already read are
      // kept apart and are not read again, so only the missing ones are.
      await stages.done(id, [await outputOf(projectDir, file)], { inputs: { ...(await sessionInputs()), ...(got.incomplete ? { incomplete: got.incomplete } : {}) }, ...(got.notes.length ? { notes: got.notes } : {}) });
      return got.candidates;
    };

    let unitsOf: Promise<{ units: Unit[]; events: SessionEvent[] }> | undefined;
    const sessionLines = () => (unitsOf ??= sessionUnits(projectDir, timeline));
    const inContext = async (picked: Candidate[]): Promise<Candidate[]> => {
      if (!picked.some(({ moment }) => !moment.whole)) return picked;
      const { units, events: said } = await sessionLines();
      const played = (await playedBy(projectDir, timeline, said)) ?? playedFromLines(units);
      const out = picked.map((candidate) => {
        if (candidate.moment.whole) return candidate;
        const moment = withContext(candidate.moment, units, said, timeline.durationSec, played);
        const added = (moment.context?.restored.length ?? 0) + (moment.context?.opened.length ?? 0);
        if (added) log(`"${moment.title}": ${moment.context!.restored.length} line(s) put back inside it and ${moment.context!.opened.length} of context before it`);
        if (moment.context?.tooLong) log(`"${moment.title}" plays ${Math.round(moment.context.playedSec)} s with the context it needs: it does not stand within three minutes`);
        return { ...candidate, moment };
      });
      // The moments as they are built, beside the stored picks (candidates-moments.json, which stays as the
      // model chose): what was put back, and what each opens on, is on record (2026-12-07 review).
      await fsp.mkdir(path.join(projectDir, 'production'), { recursive: true });
      await fsp.writeFile(path.join(projectDir, IN_CONTEXT_FILE), JSON.stringify(out, null, 2));
      return out;
    };

    const count = options.count ?? channel.shortsPerSession;
    const moments = await select('select:moments', 'Picking the best moments', { version: STAGE_VERSIONS.select, model, count, channel: channel.id, ...(long ? { windowed: `${windows.windowSec}/${windows.overlapSec}` } : {}) }, async () => {
      try {
        // (The windows' own choices are kept apart, so choosing again reads only the windows that changed.)
        let picked: Moment[];
        let incomplete: string | undefined;
        if (long) {
          const got = await spending.run(production.spend, () => pickLong({ projectDir, timeline, names, count, channel: channel.id, score: scoreOf, chooser: steps.windowChooser(), config: windows, fresh: options.fresh, log }));
          const { read, reused: kept, failed } = got.selection;
          // Not one window could be read (the model or its provider is down): that is a failure to say,
          // never "nothing was worth a Short".
          if (failed.length && failed.length === read.length && !kept.length) throw new Error(`no window of the recording could be read: ${failed[0]!.error}`);
          if (failed.length) incomplete = `${failed.length} of ${read.length + kept.length} windows could not be read (${failed.map((f) => f.id).join(', ')}), so they are read again next time`;
          picked = got.build;
        } else picked = await spending.run(production.spend, () => steps.pick(projectDir, timeline, names, count, channel.id));
        // The ones that cleared the bar first, then the rest, each group best first.
        const ranked = picked.map((moment) => ({ moment, score: scoreOf(moment), kind: kindOf(moment) })).sort((a, b) => Number(!!a.moment.belowBar) - Number(!!b.moment.belowBar) || b.score - a.score);
        return { candidates: ranked, notes: incomplete ? [incomplete] : [], ...(incomplete ? { incomplete } : {}) };
      } catch (err) {
        // With no model there is nothing to pick with: that is the session's answer until a key is added
        // (which changes this stage's model, so it is tried again then). Any other failure is tried again.
        if (model === 'none') return { candidates: [], notes: [`No moments: ${errorOf(err)}`] };
        throw err;
      }
    });
    const whole = await select('select:whole', 'Cutting the whole game', { version: STAGE_VERSIONS.select, model, whole: process.env.YAPPED_WHOLE ?? '', rules: WHOLE_GAME_RULES, ...(fastCut() ? { fastCut: 'on' } : {}), ...(pair.line ? { pair: pair.line } : {}) }, async () => {
      const notes: string[] = [];
      // The whole game as one Short, or its parts in order: the session's first Shorts (see the ranking below).
      const got = await spending.run(production.spend, () => steps.whole(projectDir, timeline, names, undefined, [], pair)).catch((err: unknown) => {
        notes.push(`${NO_WHOLE}${errorOf(err)}`);
        return null;
      });
      const ones = Array.isArray(got) ? got : got ? [got] : [];
      // The fast cut beside a finished game that plays past 100 s (its moves and its ending inside 100 s) is
      // made only when asked for, YAPPED_FAST_CUT=on (2026-12-07: the game kept whole is the Short).
      const longGame = ones.length > 1 || ones[0]?.strategy === 'extended-challenge';
      const tight = fastCut() && longGame && ones.every((one) => one.complete) ? await spending.run(production.spend, () => steps.tight(projectDir, timeline, names, undefined, pair)).catch((err: unknown) => {
        notes.push(`No complete challenge beside the whole game: ${errorOf(err)}`);
        return null;
      }) : null;
      // Who Am I, and a top-ten list, have no whole game to post: each card, round or list is a Short of its own, whole.
      const turns = ones.length ? [] : await steps.turns(projectDir, timeline, names, notes).catch((err: unknown) => {
        notes.push(`${NO_ROUNDS}${errorOf(err)}`);
        return [];
      });
      return { candidates: [...ones, ...(tight ? [tight] : []), ...turns].map((moment) => ({ moment, score: 0, kind: kindOf(moment) })), notes };
    });
    for (const note of stages.get('select:whole')?.notes ?? []) log(note);
    for (const note of stages.get('select:moments')?.notes ?? []) if (stages.get('select:moments')?.inputs.incomplete) log(note);
    // A picked moment is one stretch with the context it needs, made from the stored pick without asking a
    // model again (see withContext; 2026-12-07). A long recording's windows are long-form's and stay as they were.
    const contexted = long ? moments : await inContext(moments);
    // The game kept whole comes first: the whole game or its parts in order, then the cards, rounds and
    // lists as recorded. A picked moment is offered beside it only when it clears the high bar for a Short
    // of its own (soloVerdict: great marks, standing with its context within three minutes, not a copy of a
    // game Short); the rest are held, in the record only, never built (2026-12-07, Joel: "Don't offer
    // below-bar picks", "maybe the banter or specific part of the game can make solo edits if it is
    // absolutely a great clip"). Judged on the stored marks, so no model is asked. A long recording's picks
    // are long-form's and go to its review queue as they did.
    const offered: Candidate[] = [];
    const held: { candidate: Candidate; why: string }[] = [];
    // A great moment held only as a copy of a game Short waits for that game: it is made after all when the
    // game Short is held once built (a technical fault) or cannot be made, and held as a copy otherwise.
    const copies: { candidate: Candidate; why: string; game: string }[] = [];
    const games = whole.map(({ moment }) => ({ id: moment.id, title: moment.title, beats: moment.beats }));
    const units = !long && contexted.some(({ moment }) => !moment.whole) ? (await sessionLines()).units : [];
    for (const candidate of contexted) {
      if (long || candidate.moment.whole) {
        offered.push(candidate);
        continue;
      }
      const verdict = soloVerdict(candidate.moment, units, games);
      if (verdict.offered) offered.push(candidate);
      else if (verdict.copyOf) copies.push({ candidate, why: verdict.why, game: verdict.copyOf });
      else held.push({ candidate, why: verdict.why });
    }
    const copyOf = new Map(copies.map(({ candidate, why, game }) => [candidate.moment.id, { why, game }]));
    const ranked = [...whole, ...offered, ...copies.map(({ candidate }) => candidate)];
    const listed = [...ranked, ...held.map(({ candidate }) => candidate)];
    const heldWhy = new Map(held.map(({ candidate, why }) => [candidate.moment.id, why]));
    production.shorts = listed.map(({ moment, score, kind }, i) => {
      const why = heldWhy.get(moment.id);
      // (A held pick keeps the reviewer's own reasons beside the bar's, as a built one does: see rejections.)
      const rejected = why ? rejections([], editorialReasons(moment.review, moment.post ?? (moment.review ? !moment.belowBar : undefined))) : undefined;
      return { id: moment.id, candidate: moment.id, title: moment.title, rank: i + 1, score, kind, why: why ?? (moment.review?.note || moment.why), rendered: false, ...(moment.belowBar || why ? { belowBar: true } : {}), ...(why ? { held: true } : {}), ...(rejected ? { rejected } : {}), ...(moment.whole ? { whole: true } : {}), ...(moment.part ? { part: moment.part, parts: moment.parts } : {}), ...(moment.memories?.length ? { memories: moment.memories } : {}), ...(moment.source ? { source: moment.source } : {}) };
    });
    for (const { candidate, why } of held) log(`held: "${candidate.moment.title}": ${why}`);

    // What the packaging may claim: the ledger of what was observed, the board, and the production mode.
    const events = await readEvents(projectDir, timeline);
    const editorial: Editorial = await readEditorial(projectDir, events as never, timeline.durationSec);
    const style = editStyle();
    const out = leftOut(editorial);
    // Which kind each is, as planned; the edit's own length decides it once the edit is built.
    const challenges = challengesOf(events);
    // Whether the camera showed only its "camera off" card, looked at once and only if a reason needs it.
    let off: Promise<boolean> | undefined;
    const cameraOff = () =>
      (off ??= (async () => {
        const cam = timeline.tracks.find((track) => track.id === 'creator-cam');
        if (!cam) return false;
        return cameraWasOff(await lookAtCamera(path.join(projectDir, cam.file), 0, timeline.durationSec, true));
      })().catch(() => false));
    const fallbackOf = async (reason: string | undefined) => (reason ? { fellBack: await trueFallback(reason, events, cameraOff) } : {});
    const plannedSec = (moment: Moment) => moment.playedSec ?? subtract(moment.beats, out).reduce((sum, beat) => sum + beat.endSec - beat.startSec, 0);
    const kindNow = (short: ProducedShort, moment: Moment, playedSec: number) => {
      const { strategy, note } = strategyOf({ ...moment, beats: subtract(moment.beats, out) }, challenges, playedSec);
      Object.assign(short, { strategy, playedSec: Math.round(playedSec * 10) / 10 });
      if (note) short.strategyNote = note;
      else delete short.strategyNote;
    };
    listed.forEach(({ moment }, i) => kindNow(production.shorts[i]!, moment, plannedSec(moment)));

    await fsp.mkdir(path.join(projectDir, 'edits'), { recursive: true });
    const refs = await steps.references(sessionId).catch((err: unknown) => {
      // Not knowing what is posted is treated as everything being posted: nothing is overwritten.
      log(`Could not read the publishing records, so no edit is overwritten: ${errorOf(err)}`);
      return null;
    });
    const named = (editId: string | undefined) => !!editId && (refs === null || refs.has(editId));
    const editFile = (id: string) => path.join(projectDir, 'edits', `${id}.json`);
    const onDisk = (id: string) => fs.existsSync(editFile(id)) || fs.existsSync(path.join(projectDir, 'edits', id));
    // The id of a new revision beside one a post names: the first `-r<k>` from `from` that nothing on disk
    // has and no post names. Counted from what is there, not from the stage's revision, which does not
    // move when the same work is done again ("cut it again"), so two forks can never land on one id.
    const forkOf = (candidate: string, from: number) => {
      for (let k = Math.max(2, from); ; k++) {
        const id = `${candidate}-r${k}`;
        if (!onDisk(id) && (refs === null || !refs.has(id))) return { id, revision: k };
      }
    };
    // What was made before a leave-out was known shows what the creator asked to keep out. When the
    // output cannot be made now, the old one is put aside (never deleted) so it is not offered for
    // posting, unless a post names it, which keeps it where it is.
    const putAside = async (what: string, files: string[]) => {
      const dir = path.join(projectDir, 'production', 'superseded', `${what}-${Date.now()}`);
      for (const file of files.filter((f) => fs.existsSync(f))) {
        await fsp.mkdir(dir, { recursive: true });
        await fsp.rename(file, path.join(dir, path.basename(file)));
      }
    };
    // Below-bar Shorts made before are put aside (never deleted) so they are not offered: a held moment's
    // edit, and what the last run made below the bar, or kept whole, that this run does not make (an old fast
    // cut, a whole game now in parts). One a post names stays where it is.
    const making = new Set(ranked.map(({ moment }) => moment.id));
    const stale = new Set<string>();
    for (const { candidate } of held) {
      stale.add(candidate.moment.id);
      const editId = stages.get(`edit:${candidate.moment.id}`)?.editId;
      if (editId) stale.add(editId);
    }
    // (Only when the whole-game step itself worked: a step that failed made no game Short, which is not the
    // game Short no longer being made, so what the last run made of the game stays where it is. 2026-12-07 review.)
    const wholeFailed = (stages.get('select:whole')?.notes ?? []).some((note) => note.startsWith(NO_WHOLE) || note.startsWith(NO_ROUNDS));
    for (const short of before?.shorts ?? []) if (!making.has(short.candidate ?? short.id) && (short.belowBar || short.held || (short.whole && !wholeFailed))) stale.add(short.id);
    for (const id of stale) {
      if (!onDisk(id)) continue;
      if (named(id)) log(`The edit "${id}" is no longer offered, but a post names it, so it is kept where it is`);
      else {
        await putAside(id, [editFile(id), path.join(projectDir, 'edits', id)]);
        log(`The edit "${id}" is not offered (below the bar, or no longer made), so it was put aside`);
      }
    }
    const poses = sha256((fs.existsSync(avatarDir) ? fs.readdirSync(avatarDir) : []).sort().join('|'));
    // A rendered Short that cleared the bar has its words drafted now, once, so its review card is not
    // blank and the phone pays for nothing twice (YAPPED_WORDS_AT_PRODUCE=off: only when asked). Words
    // already kept for the same cut are not drafted again. A failure is one log line, never the Short's.
    const wordsFor = async (short: ProducedShort) => {
      if (!wordsAtProduce() || info.test || short.held || short.belowBar || short.error || !short.rendered) return;
      await spending.run(production.spend, () => steps.words(sessionId, short.id)).catch((err: unknown) => log(`The words for "${short.title}" could not be drafted: ${errorOf(err)}`));
    };

    // 2. Each Short on its own: its edit decision, then its video. A failure stops that Short only.
    for (const [i, { moment, kind }] of ranked.entries()) {
      const short = production.shorts[i]!;
      const candidate = moment.id;
      const copy = copyOf.get(candidate);
      if (copy) {
        const game = production.shorts.find((s) => s.candidate === copy.game);
        if (game && !game.held && !game.error) {
          // Its game Short is offered: this is a copy of it, held like any pick below the bar.
          Object.assign(short, { belowBar: true, held: true, why: copy.why });
          log(`held: "${moment.title}": ${copy.why}`);
          const editId = stages.get(`edit:${candidate}`)?.editId;
          for (const id of new Set([candidate, ...(editId ? [editId] : [])]))
            if (onDisk(id) && !named(id)) {
              await putAside(id, [editFile(id), path.join(projectDir, 'edits', id)]);
              log(`The edit "${id}" is not offered (below the bar, or no longer made), so it was put aside`);
            }
          continue;
        }
        log(`"${moment.title}" is offered after all: the game Short it is mostly the same stretch as is not offered`);
      }
      const editStage = `edit:${candidate}`;
      const renderStage = `render:${candidate}`;
      let edit: BuiltEdit;
      // The title and stake line may only say what the cut and the session's evidence show. A planned
      // payoff that never happened, a win nobody had, a price nobody paid: replaced, and the reason kept.
      // (Checked against the beats with the left-out stretches taken out, as the cut will be: a whole game
      // is one beat, and a reversal Joel left out of the middle of it is not in the video.)
      const fallback = moment.whole ? `${deckTitle || 'The game'}: the whole game` : `${deckTitle || 'The game'}: ${names.creator} vs ${names.cohost}`;
      const packaged = checkPackaging({ title: moment.title, stake: moment.stake || undefined }, fallback, { ledger: editorial.ledger, production: editorial.production, names, events: events as never, within: subtract(moment.beats, out), out });
      if (packaged.title !== moment.title) {
        short.titleWas = moment.title;
        short.title = packaged.title;
        log(`Short ${i + 1}: the title "${moment.title}" says what the evidence does not show (${packaged.checks[0]!.unsupported.join('; ')}), so it is "${packaged.title}"`);
      }
      // (A replaced title is a repair, not a rejection: it is kept in `titleWas` and the edit's `packaging`.)
      const editorialFaults = editorialReasons(moment.review, moment.post ?? (moment.review ? !moment.belowBar : undefined));
      try {
        // (The record's line is made by rule from the record, so it needs no check against this session's evidence.)
        const hook = deckTitle ? { text: deckTitle, sub: pair.line || packaged.stake || undefined } : undefined;
        const inputs = { ...(await sessionInputs()), decision: sha256(JSON.stringify({ beats: moment.beats, title: packaged.title, hook, names })), poses };
        const config = { version: STAGE_VERSIONS.edit, style };
        const was = stages.get(editStage);
        if (!options.fresh && was?.status === 'done' && was.key === stageKey(inputs, config) && was.editId && fs.existsSync(editFile(was.editId))) {
          edit = JSON.parse(await fsp.readFile(editFile(was.editId), 'utf8')) as BuiltEdit;
          const now = await outputOf(projectDir, editFile(was.editId));
          if (now.sha256 !== was.outputs[0]?.sha256) {
            // Changed by hand since it was built (a cut moved in the editor): that is the decision now, as
            // a new revision, and it is rendered again from it rather than built over.
            await stages.patch(editStage, { revision: was.revision + 1, outputs: [now], notes: [...(was.notes ?? []), `revision ${was.revision + 1}: the edit decision was changed by hand`] });
          } else reused.push(editStage);
        } else {
          // A new revision of an edit a post names gets an id of its own; anything else is rebuilt in place.
          // (Whatever state the stage was left in: a run that failed or was cut off still has the named
          // edit on disk.)
          const target = was?.editId ?? candidate;
          const fork = named(target) && onDisk(target) ? forkOf(candidate, (was?.revision ?? 1) + 1) : null;
          const editId = fork ? fork.id : target;
          await at(`Making Short ${i + 1} of ${ranked.length}: ${packaged.title}`);
          await stages.begin(editStage, { kind: 'edit', candidate, editId, contentKind: kind, inputs, config, ...(fork ? { previous: target } : {}) });
          if (fork) await stages.patch(editStage, { revision: fork.revision });
          edit = { ...(await steps.build({ projectDir, timeline, id: editId, title: packaged.title, beats: moment.beats, hook, names, avatarDir, style })), kind, ...(packaged.checks.length ? { packaging: packaged.checks } : {}) };
          await fsp.writeFile(editFile(editId), JSON.stringify(edit, null, 2));
          await stages.done(editStage, [await outputOf(projectDir, editFile(editId))]);
        }
      } catch (err) {
        if (stages.get(editStage)?.status === 'running') await stages.failed(editStage, err);
        const stale = stages.get(editStage)?.editId;
        if (err instanceof LeftOutError && stale && onDisk(stale)) {
          if (named(stale)) log(`Short ${i + 1}: the edit "${stale}" a post names is kept as it is, though it now reaches into what was left out`);
          else {
            await putAside(stale, [editFile(stale), path.join(projectDir, 'edits', stale)]);
            log(`Short ${i + 1}: the earlier edit "${stale}" reaches into what was left out, so it was put aside`);
          }
        }
        short.error = `Could not build the edit: ${errorOf(err)}`;
        log(`Short ${i + 1} (${moment.title}): ${short.error}`);
        continue;
      }
      const built = stages.get(editStage)!;
      Object.assign(short, { id: edit.id, revision: built.revision, ...(built.previous ? { previous: built.previous } : {}) });
      if (edit.cuts?.length) kindNow(short, moment, edit.cuts.reduce((sum, cut) => sum + cut.endSec - cut.startSec, 0));
      // Technical and editorial reasons apart. A technical fault that rejects the cut keeps it below the bar
      // as surely as the reviewer's verdict does: autopilot never posts either.
      const rejected = rejections(edit.evidence?.rejects ? edit.evidence.technical : [], editorialFaults);
      if (rejected) short.rejected = rejected;
      if (edit.evidence?.rejects) {
        short.belowBar = true;
        if (!long) {
          // A technical fault: held, and not rendered. The edit's decision stays as the record; a video of it
          // made before is put aside, unless a post names it.
          short.held = true;
          short.why = `a technical fault in the cut: ${edit.evidence.technical.join('; ') || 'rejected by the measured evidence'}`;
          log(`held: "${short.title}": ${short.why}`);
          const video = path.join(projectDir, 'edits', edit.id);
          if (fs.existsSync(video) && !named(edit.id)) await putAside(`${edit.id}-video`, [video]);
          continue;
        }
      }
      if (options.render === false) continue;

      try {
        const config = { version: STAGE_VERSIONS.render, persona, layout: process.env.YAPPED_LAYOUT ?? '' };
        const inputs = { edit: built.outputs[0]?.sha256 ?? 'none', source };
        const key = stageKey(inputs, config);
        const done = stages.usable(renderStage, key);
        if (done && done.editId === edit.id) {
          reused.push(renderStage);
          Object.assign(short, { rendered: true, ...(done.result?.layout ? { layout: done.result.layout as Layout } : {}), ...(await fallbackOf(done.result?.fellBack as string | undefined)) });
          await wordsFor(short);
          continue;
        }
        const was = stages.get(renderStage);
        if (was?.status === 'done' && was.editId === edit.id && named(edit.id)) {
          // The decision is the same but the renderer or its settings changed, and a post names the video
          // there now: the new one is made under a new id, beside it.
          const { id: editId, revision } = forkOf(candidate, built.revision + 1);
          edit = { ...edit, id: editId };
          await fsp.writeFile(editFile(editId), JSON.stringify(edit, null, 2));
          await stages.patch(editStage, { editId, previous: built.editId, revision, outputs: [await outputOf(projectDir, editFile(editId))] });
          Object.assign(short, { id: editId, revision, previous: built.editId });
        }
        await at(`Rendering Short ${i + 1} of ${ranked.length}: ${moment.title}`);
        await stages.begin(renderStage, { kind: 'render', candidate, editId: edit.id, contentKind: kind, inputs: { edit: stages.get(editStage)!.outputs[0]?.sha256 ?? 'none', source }, config });
        const made = await steps.render({ projectDir, timeline, edit, persona, soundDir: path.join(projectsDir, '_sounds'), say: log });
        await stages.done(renderStage, [await outputOf(projectDir, made.file)], { result: { layout: made.layout, ...(made.fellBack ? { fellBack: made.fellBack } : {}) } });
        Object.assign(short, { rendered: true, layout: made.layout, ...(await fallbackOf(made.fellBack)) });
        await wordsFor(short);
      } catch (err) {
        if (stages.get(renderStage)?.status === 'running') await stages.failed(renderStage, err);
        short.error = `Could not render it: ${errorOf(err)}`;
        log(`Short ${i + 1} (${moment.title}): ${short.error}`);
      }
    }

    // 3. The full episode. The Shorts stand without it: a session with no game, or a cohost with no art, has none.
    // A long recording has its chapters, its segment videos and a review queue instead: one episode of
    // hours, described from its whole transcript in one prompt, is what the windows are there to avoid.
    if (long) await longStage(stages, projectDir, timeline, production, steps, named, source, options.render !== false, reused, at, log);
    else if (options.render !== false) await episodeStage(stages, sessionId, projectDir, production, steps, named, source, sessionInputs, reused, at, log);

    const made = production.shorts.filter((short) => !short.error && !short.held).length;
    const heldCount = production.shorts.filter((short) => short.held).length;
    const choosing = stages.get('select:moments');
    if (long && choosing?.status === 'failed') {
      // A long recording whose windows could not be read has not been chosen from: it is not "nothing
      // worth a Short", and failing lets it be queued again.
      production.status = 'failed';
      production.error = `The moments could not be chosen: ${choosing.error ?? 'the windows could not be read'}`;
    } else if (ranked.length && !production.shorts.some((short) => !short.error)) {
      production.status = 'failed';
      production.error = `None of the ${ranked.length} Shorts could be made: ${production.shorts[0]?.error ?? ''}`;
    } else production.status = 'done';
    const failed = production.shorts.filter((short) => short.error).length;
    const heldNote = heldCount ? `, ${heldCount} held below the bar` : '';
    await at(production.status === 'failed' && !ranked.length ? production.error! : ranked.length ? `${made} Shorts ready${heldNote}${failed ? `, ${failed} could not be made` : ''}` : heldCount ? `No Shorts offered: ${heldCount} picked moment${heldCount === 1 ? ' was' : 's were'} held below the bar (the record says why)` : noShorts(model !== 'none', events, stages.get('select:whole')?.notes ?? []));
  } catch (err) {
    production.status = 'failed';
    production.error = errorOf(err);
    log(`Failed: ${production.error}`);
  }
  production.finishedAt = new Date().toISOString();
  if (reused.length) production.reused = [...reused];
  await write(sessionId, production);
  return production;
}

/**
 * The long recording's own outputs: the archive's chapters, its segments as videos where one stands on its
 * own (each a stage, `segment:<id>`, kept and resumed like a Short's render), and the review queue.
 */
async function longStage(
  stages: Stages,
  projectDir: string,
  timeline: Timeline,
  production: Production,
  steps: ProduceSteps,
  named: (editId: string | undefined) => boolean,
  source: string,
  render: boolean,
  reused: string[],
  at: (step: string) => Promise<void>,
  log: (line: string) => void,
) {
  await at('Chaptering the show and choosing its segments');
  const { index, candidates, segments, events, editorial } = await longOutputs({ projectDir, timeline, config: longConfig() });
  const segmentVideos = new Map<string, string>();
  let rendered = 0;
  for (const segment of segments.filter((s) => s.selected)) {
    const id = `segment:${segment.segmentId}`;
    const config = { version: STAGE_VERSIONS.segment };
    const inputs = { cut: sha256(JSON.stringify({ pieces: segment.pieces, chapters: segment.chapters, title: segment.title })), source };
    const outDir = path.join(projectDir, LONG_DIR, 'segments', segment.segmentId);
    const file = path.join(outDir, 'segment.mp4');
    const rel = path.relative(projectDir, file).split(path.sep).join('/');
    if (!render) continue;
    if (stages.usable(id, stageKey(inputs, config))) {
      reused.push(id);
      segmentVideos.set(segment.id, rel);
      rendered++;
      continue;
    }
    if (named(segment.id) && fs.existsSync(file)) {
      // A post names the video as it is, and it has one place on disk: kept, like a named episode. (On
      // every run, not only the first after the change: a hold is not a finish, so it is checked again.)
      await stages.begin(id, { kind: 'render', candidate: segment.id, editId: segment.id, contentKind: 'segment', inputs, config });
      await stages.failed(id, 'a post names the segment video as it is, so it was not made again over it', 'held');
      segmentVideos.set(segment.id, rel);
      continue;
    }
    await at(`Rendering the segment "${segment.title}"`);
    await stages.begin(id, { kind: 'render', candidate: segment.id, editId: segment.id, contentKind: 'segment', inputs, config });
    try {
      const made = await steps.renderSegment({ projectDir, timeline, candidate: segment, outDir, log });
      await fsp.writeFile(path.join(outDir, 'segment.json'), JSON.stringify({ kind: 'segment', id: segment.id, title: segment.title, durationSec: made.durationSec, chapters: segment.chapters, youtubeChapters: segment.youtubeChapters, pieces: segment.pieces, reasons: segment.reasons, madeAt: new Date().toISOString() }, null, 2));
      await stages.done(id, [await outputOf(projectDir, made.file)]);
      segmentVideos.set(segment.id, rel);
      rendered++;
    } catch (err) {
      await stages.failed(id, err);
      log(`The segment "${segment.title}" could not be rendered: ${errorOf(err)}`);
    }
  }
  const built = new Map(production.shorts.filter((s) => s.candidate && !s.error).map((s) => [s.candidate!, { editId: s.id, ...(s.rendered ? { video: `edits/${s.id}` } : {}) }]));
  for (const short of production.shorts) {
    const links = candidates.find((c) => c.moment.id === short.candidate)?.sameExchangeAs;
    if (links?.length) short.sameExchangeAs = links;
  }
  const queue = reviewQueue({ projectDir, index, events, editorial, candidates, segments, built, segmentVideos });
  let selection: { read?: string[]; reused?: string[]; failed?: unknown[] } = {};
  try {
    selection = JSON.parse(await fsp.readFile(path.join(projectDir, LONG_DIR, 'selection.json'), 'utf8')) as typeof selection;
  } catch {
    // No window was read (no model): every count of windows read is nought.
  }
  const windowsFailed = !reused.includes('select:moments') ? (selection.failed?.length ?? 0) : 0;
  // "Nothing worth proposing" is only an answer about the windows that were read.
  if (queue.nothing && windowsFailed) queue.nothing += ` ${windowsFailed} windows could not be read, and are read again on the next run.`;
  await writeQueue(projectDir, queue);
  production.long = {
    showId: index.showId,
    segments: index.segments.length,
    windows: queue.counts.windows,
    windowsRead: reused.includes('select:moments') ? 0 : (selection.read?.length ?? 0),
    windowsReused: reused.includes('select:moments') ? queue.counts.windows : (selection.reused?.length ?? 0),
    queue: `${LONG_DIR.split(path.sep).join('/')}/queue.json`,
    chapters: `${LONG_DIR.split(path.sep).join('/')}/chapters.txt`,
    segmentsOffered: segments.filter((s) => s.selected).length,
    segmentsRendered: rendered,
    ...(queue.nothing ? { nothing: queue.nothing } : {}),
    ...(windowsFailed ? { windowsFailed } : {}),
  };
  if (queue.nothing) log(queue.nothing);
}

async function episodeStage(
  stages: Stages,
  sessionId: string,
  projectDir: string,
  production: Production,
  steps: ProduceSteps,
  named: (editId: string | undefined) => boolean,
  source: string,
  sessionInputs: () => Promise<Record<string, string>>,
  reused: string[],
  at: (step: string) => Promise<void>,
  log: (line: string) => void,
) {
  const id = 'episode';
  const config = { version: STAGE_VERSIONS.episode, model: steps.hasModel() ? (process.env.YAPPED_CAPTION_MODEL ?? 'anthropic/claude-sonnet-5.5') : 'none' };
  const inputs = { ...(await sessionInputs()), source };
  const described = async () => JSON.parse(await fsp.readFile(path.join(projectDir, 'episode', 'episode.json'), 'utf8')) as Episode;
  const done = stages.usable(id, stageKey(inputs, config));
  if (done) {
    reused.push(id);
    const episode = await described().catch(() => null);
    if (episode) production.episode = { title: episode.title, durationSec: episode.durationSec, kind: 'episode', ...(episode.warnings?.length ? { warnings: episode.warnings } : {}) };
    return;
  }
  if (named('episode') && fs.existsSync(path.join(projectDir, 'episode', 'episode.mp4'))) {
    // Its inputs changed, but a post names the episode as it is, and it has one place on disk. It is kept;
    // making the new one is left to the creator. Checked whatever the stage's last state, held included:
    // a hold is not a finish, and the run after one must not make the episode over it.
    await stages.begin(id, { kind: 'episode', inputs, config, contentKind: 'episode' });
    await stages.failed(id, 'a post names the episode as it is, so it was not made again over it', 'held');
    const episode = await described().catch(() => null);
    if (episode) production.episode = { title: episode.title, durationSec: episode.durationSec, kind: 'episode', ...(episode.warnings?.length ? { warnings: episode.warnings } : {}) };
    return;
  }
  await at('Making the full episode');
  await stages.begin(id, { kind: 'episode', inputs, config, contentKind: 'episode' });
  try {
    const episode = await spending.run(production.spend, () => steps.episode(sessionId, log));
    const outputs = await Promise.all(['episode.mp4', 'episode.json', 'episode.uncut.mp4', 'episode.edit.json'].map((name) => path.join(projectDir, 'episode', name)).filter((file) => fs.existsSync(file)).map((file) => outputOf(projectDir, file)));
    await stages.done(id, outputs);
    production.episode = { title: episode.title, durationSec: episode.durationSec, kind: 'episode', ...(episode.warnings?.length ? { warnings: episode.warnings } : {}) };
  } catch (err) {
    await stages.failed(id, err);
    log(`No full episode: ${errorOf(err)}`);
    // An episode made before a leave-out in the middle was known shows it: put aside, not offered.
    // (One a post names never gets here: it is held above.)
    if (err instanceof LeftOutError && fs.existsSync(path.join(projectDir, 'episode', 'episode.mp4'))) {
      const dir = path.join(projectDir, 'production', 'superseded', `episode-${Date.now()}`);
      await fsp.mkdir(dir, { recursive: true });
      for (const name of ['episode.mp4', 'episode.json']) if (fs.existsSync(path.join(projectDir, 'episode', name))) await fsp.rename(path.join(projectDir, 'episode', name), path.join(dir, name));
      log('The earlier full episode shows what was left out, so it was put aside');
    }
  }
}

/**
 * What a finished production hands to autopilot. A long recording's Shorts are offered in its review
 * queue as awaiting Joel's review: nothing of it is posted on autopilot, whatever the channel's setting.
 */
export async function postAfter(sessionId: string, production: Production, log: (line: string) => void, post: typeof autopost = autopost): Promise<void> {
  if (production.long) {
    log('A long recording waits for review: autopilot posts nothing of it');
    return;
  }
  await post(sessionId, production, log);
}

const waiting: string[] = [];
/** Sessions the creator asked to have cut again from the start, choosing anew. */
const fresh = new Set<string>();
let busy = false;

async function drain() {
  if (busy) return;
  busy = true;
  for (let next = waiting.shift(); next; next = waiting.shift()) {
    const sessionId = next;
    const log = (line: string) => console.log(`[produce ${sessionId}] ${line}`);
    // Cutting a session transcribes it on the same graphics card the producer's ears run on. Done while
    // the creator is recording the next one, it slowed those ears enough that short bids went missing.
    // So it waits for the studio to be free (and gives up waiting after an hour).
    await studioFree(45_000, () => log('waiting for the studio to be free'));
    const again = fresh.delete(sessionId);
    await produce(sessionId, { log, fresh: again })
      // A channel on autopilot posts what cleared the bar; every other channel waits for the creator.
      .then(async (production) => {
        await postAfter(sessionId, production, log);
        // Tell the creator's phone, if it asked to be told.
        await notify().catch(() => 0);
      })
      .catch((err: unknown) => console.error(`[produce ${sessionId}]`, err));
  }
  busy = false;
}

/**
 * Queue a session to be cut. Does nothing if it is already queued, being worked on, or done.
 *
 * `again` cuts it even so. A session that finished is chosen anew (the creator asked for another cut); one
 * that failed or was cut off carries on from its finished stages.
 */
export function produceLater(sessionId: string, again = false): void {
  void (async () => {
    const was = await productionOf(sessionId);
    if (waiting.includes(sessionId) || (!again && was && was.status !== 'failed')) return;
    if (was?.status === 'working' && busy) return;
    if (again && was?.status === 'done') fresh.add(sessionId);
    waiting.push(sessionId);
    const channel = was?.channel ?? (await sessionInfo(path.join(projectsDir, sessionId))).channel;
    await write(sessionId, { status: 'waiting', step: 'Waiting its turn', channel, startedAt: new Date().toISOString(), shorts: [], spend: { usd: 0, calls: 0, unpriced: 0 } }).catch(() => undefined);
    void drain();
  })();
}

/** After a restart, pick up anything that was queued or cut off part way. Finished stages are not done again. */
export async function resumeProductions() {
  const sessions = (await fsp.readdir(projectsDir).catch(() => [])).filter((name) => SESSION.test(name) && !name.startsWith('_'));
  for (const sessionId of sessions) {
    const was = await productionOf(sessionId);
    if (was && (was.status === 'waiting' || was.status === 'working')) produceLater(sessionId, true);
  }
}
