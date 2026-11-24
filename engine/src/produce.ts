import { studioFree } from './live/open.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Timeline } from '@yapped/shared';
import { getChannel, sessionInfo } from './channels.js';
import { projectsDir, repoRoot } from './config.js';
import { autopost } from './autopilot.js';
import { makeEpisode } from './episode.js';
import { notify } from './push.js';
import { UserError } from './http-util.js';
import { spending, type Tally } from './llm/llm.js';
import { buildEdit } from './render/autoedit.js';
import { pickMoments, type Moment } from './render/moments.js';
import { renderShort, type Layout } from './render/layout.js';
import { turnMoments, wholeGameMoment } from './render/whole-game.js';
import { SESSION } from './shorts.js';

/**
 * Turning a recorded session into ranked, rendered Shorts, with nobody asking.
 *
 * It starts by itself when a live session is saved, and can be started again by hand or by an agent.
 * One session is worked on at a time: rendering uses the whole machine. Where it has got to is kept in
 * the session's own produce.json, so the studio can show it and a restart does not lose it.
 */

export interface ProducedShort {
  id: string;
  title: string;
  /** 1 is the one to post first. */
  rank: number;
  /** What the rank is made from: the reviewer's marks out of ten, plus a little for lines the audio marks hot. */
  score: number;
  why: string;
  rendered: boolean;
  /** The layout it was rendered in, and why it is not the studio when it is not. */
  layout?: Layout;
  fellBack?: string;
  /** The reviewer did not think it was good enough to post. It is still made, for the creator to judge. */
  belowBar?: boolean;
  /** The whole game as one Short: the kind the channel to beat posts. Listed after the moments, and never posted by autopilot. */
  whole?: boolean;
  /** What the cohost was reminded of from earlier sessions inside this Short, so its views can be compared with the rest. */
  memories?: string[];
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
  episode?: { title: string; durationSec: number };
  /** What the language models cost for this session's edit. Voice and transcription are not counted yet. */
  spend: Tally;
}

/**
 * Sessions shorter than this are tests, not shows. (It was ninety seconds, and a whole five-item ranking
 * played in eighty-eight, which is the length of the Shorts this is all measured against, was refused.)
 */
const MIN_SESSION_SEC = 45;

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
export function scoreOf(moment: Pick<Moment, 'review' | 'hot'>): number {
  const r = moment.review;
  const marks = r ? (r.hook + r.payoff + r.clarity + r.conflict) / 4 : 5;
  return Math.round((marks + Math.min(moment.hot ?? 0, 2) * 0.5) * 100) / 100;
}

export interface ProduceOptions {
  count?: number;
  creator?: string;
  render?: boolean;
  log?: (line: string) => void;
}

/** Pick, build, render and rank one session's Shorts. */
export async function produce(sessionId: string, options: ProduceOptions = {}): Promise<Production> {
  if (!SESSION.test(sessionId) || sessionId.startsWith('_')) throw new UserError('That is not a session.');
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

  const production: Production = { status: 'working', step: 'Reading the session', channel: channel.id, startedAt: new Date().toISOString(), shorts: [], spend: { usd: 0, calls: 0, unpriced: 0 } };
  const at = async (step: string) => {
    production.step = step;
    log(step);
    await write(sessionId, production);
  };

  try {
    await at('Reading the session');
    if (timeline.durationSec < MIN_SESSION_SEC) throw new UserError(`Too short to cut (${Math.round(timeline.durationSec)} seconds).`);
    // The opening title is the game's own name, from the deck that was played.
    const deckDir = path.join(projectDir, 'deck');
    const deckFile = fs.existsSync(deckDir) ? fs.readdirSync(deckDir).find((name) => name.endsWith('.json')) : undefined;
    const deckTitle = deckFile ? ((JSON.parse(await fsp.readFile(path.join(deckDir, deckFile), 'utf8')) as { title?: string }).title ?? '') : '';

    await at('Picking the best moments');
    const moments = await spending.run(production.spend, () => pickMoments(projectDir, timeline, names, options.count ?? channel.shortsPerSession, channel.id));
    // The ones that cleared the bar first, then the rest, each group best first.
    const ranked = moments.map((moment) => ({ moment, score: scoreOf(moment) })).sort((a, b) => Number(!!a.moment.belowBar) - Number(!!b.moment.belowBar) || b.score - a.score);
    // The whole game as one Short goes after the moments: it is a different kind of video, not a rival for their rank.
    const whole = await spending.run(production.spend, () => wholeGameMoment(projectDir, timeline, names)).catch((err: unknown) => {
      log(`No whole-game Short: ${err instanceof Error ? err.message : err}`);
      return null;
    });
    if (whole) ranked.push({ moment: whole, score: 0 });
    // Who Am I a turn at a time has no whole game to post: each card is a Short of its own, whole.
    const turns = whole ? [] : await turnMoments(projectDir, timeline, names).catch(() => []);
    for (const turn of turns) ranked.push({ moment: turn, score: 0 });
    production.shorts = ranked.map(({ moment, score }, i) => ({ id: moment.id, title: moment.title, rank: i + 1, score, why: moment.review?.note || moment.why, rendered: false, ...(moment.belowBar ? { belowBar: true } : {}), ...(moment.whole ? { whole: true } : {}), ...(moment.memories?.length ? { memories: moment.memories } : {}) }));

    await fsp.mkdir(path.join(projectDir, 'edits'), { recursive: true });
    for (const [i, { moment }] of ranked.entries()) {
      await at(`Making Short ${i + 1} of ${ranked.length}: ${moment.title}`);
      const edit = await buildEdit({ projectDir, timeline, id: moment.id, title: moment.title, beats: moment.beats, hook: deckTitle ? { text: deckTitle, sub: moment.stake || undefined } : undefined, names, avatarDir });
      await fsp.writeFile(path.join(projectDir, 'edits', `${moment.id}.json`), JSON.stringify(edit, null, 2));
      if (options.render === false) continue;
      const made = await renderShort({ projectDir, timeline, edit, persona, soundDir: path.join(projectsDir, '_sounds'), say: log });
      Object.assign(production.shorts[i]!, { rendered: true, layout: made.layout, ...(made.fellBack ? { fellBack: made.fellBack } : {}) });
    }
    if (options.render !== false) {
      await at('Making the full episode');
      // The Shorts stand without it: a session with no game, or a cohost with no art, has none.
      const episode = await spending.run(production.spend, () => makeEpisode(sessionId, log)).catch((err: unknown) => {
        log(`No full episode: ${err instanceof Error ? err.message : err}`);
        return null;
      });
      if (episode) production.episode = { title: episode.title, durationSec: episode.durationSec };
    }
    production.status = 'done';
    await at(ranked.length ? `${ranked.length} Shorts ready` : 'Nothing in this session was worth a Short');
  } catch (err) {
    production.status = 'failed';
    production.error = err instanceof Error ? err.message : String(err);
    log(`Failed: ${production.error}`);
  }
  production.finishedAt = new Date().toISOString();
  await write(sessionId, production);
  return production;
}

const waiting: string[] = [];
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
    await produce(sessionId, { log })
      // A channel on autopilot posts what cleared the bar; every other channel waits for the creator.
      .then(async (production) => {
        await autopost(sessionId, production, log);
        // Tell the creator's phone, if it asked to be told.
        await notify().catch(() => 0);
      })
      .catch((err: unknown) => console.error(`[produce ${sessionId}]`, err));
  }
  busy = false;
}

/** Queue a session to be cut. Does nothing if it is already queued, being worked on, or done. */
export function produceLater(sessionId: string, again = false): void {
  void (async () => {
    const was = await productionOf(sessionId);
    if (waiting.includes(sessionId) || (!again && was && was.status !== 'failed')) return;
    if (was?.status === 'working' && busy) return;
    waiting.push(sessionId);
    const channel = was?.channel ?? (await sessionInfo(path.join(projectsDir, sessionId))).channel;
    await write(sessionId, { status: 'waiting', step: 'Waiting its turn', channel, startedAt: new Date().toISOString(), shorts: [], spend: { usd: 0, calls: 0, unpriced: 0 } }).catch(() => undefined);
    void drain();
  })();
}

/** After a restart, pick up anything that was queued or cut off part way. */
export async function resumeProductions() {
  const sessions = (await fsp.readdir(projectsDir).catch(() => [])).filter((name) => SESSION.test(name) && !name.startsWith('_'));
  for (const sessionId of sessions) {
    const was = await productionOf(sessionId);
    if (was && (was.status === 'waiting' || was.status === 'working')) produceLater(sessionId, true);
  }
}
