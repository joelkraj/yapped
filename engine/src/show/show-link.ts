import fsp from 'node:fs/promises';
import path from 'node:path';
import type { HealthState, LiveCommand, LiveEvent, Participation, ShowState } from '@yapped/shared';
import { projectsDir } from '../config.js';
import { getSession } from '../project.js';
import { restreamStatus, restreamToken } from '../live/restream.js';
import { chatDesk, SHOW_CHAT_BUDGET, type ChatLine, type ChatVerdict } from './chat-desk.js';
import { chatHealth, destinationHealth, diskHealth, liveWatch, obsOffHealth, readDestinations, recordingHealth, restreamHealth, type Destination, type RecordingSample } from './health.js';
import { briefOf, publicItem } from './items.js';
import { engineObs, OBS_SCENES } from './obs-link.js';
import { program } from './program.js';
import { createShows, SHOW_ID, type Shows } from './shows.js';
import { spendingHealth } from '../budget/budget.js';

/**
 * The engine's side of shows: its one store of shows, the tap a live session hands its events to, the
 * chat check a session runs each chat line through, and the health gathered from everything that can
 * be looked at without leaving this computer (and Restream's list, when the creator is signed in).
 */

let made: Shows | null = null;

/** The show whose item the program is naming now, so another show being put away cannot take it down. */
let itemShow: string | null = null;

/**
 * The engine's shows, in `projects/_shows`. A show's scene moves OBS too, when OBS control is on, and
 * the item a show puts on is named on the program, by its public fields only (items.ts publicItem).
 */
export function engineShows(): Shows {
  if (!made) {
    made = createShows(path.join(projectsDir, '_shows'), undefined, {
      onScene: (scene) => void engineObs()?.setScene(OBS_SCENES[scene]).catch(() => undefined),
      onItem: (item, record) => {
        const showId = record.rundown.showId;
        if (item) itemShow = showId;
        else if (itemShow !== null && itemShow !== showId) return;
        else itemShow = null;
        program.setItem(item ? publicItem(item) : null);
      },
    });
    const shows = made;
    // Waiting advances and budgets are looked at every couple of seconds. The timer never keeps the engine up.
    const timer = setInterval(() => {
      try {
        shows.tick();
      } catch (err) {
        console.error('[show] could not look at the shows:', err instanceof Error ? err.message : err);
      }
    }, 2000);
    timer.unref();
  }
  return made;
}

let taps = 0;
/**
 * The tap in a live session (socket.ts): every event the studio is sent passes through it. The voice and
 * listening health are read from every session; a session opened with `show=<id>&segment=<id>` is also
 * attached to its show, told where the show stands, and tells the show when it is at a boundary. Nothing
 * here can stop the session.
 */
export function showTap(
  ws: { once(event: 'close', listener: () => void): unknown },
  params: URLSearchParams,
  send: (state: ShowState) => void,
  shows: () => Shows = engineShows,
  direct: ((command: LiveCommand) => void) | null = null,
): (event: LiveEvent) => void {
  const id = `live-${++taps}`;
  liveWatch.opened(id);
  const showId = params.get('show') ?? '';
  const segmentId = params.get('segment') ?? '';
  let attached: ReturnType<Shows['attach']> | null = null;
  let tried = !(showId && segmentId && SHOW_ID.test(showId));
  let failed = false;
  const safely = (run: () => void) => {
    try {
      run();
    } catch (err) {
      if (!failed) console.error('[show] the show missed an event (the session carries on):', err instanceof Error ? err.message : err);
      failed = true;
    }
  };
  ws.once('close', () => {
    liveWatch.closed(id);
    safely(() => attached?.detach());
  });
  // How the cohost takes part, and the mutes, are the show's (a break is offstage by default), and the
  // session is told them as the same commands the studio's own controls send: its direction acts on them,
  // the show only says what they are. Only for this connection's own segment: a connection being closed at
  // a boundary is not given the next segment's.
  // The item that is on is told the same way: one command each time it changes, with what the cohost may
  // know of it (items.ts briefOf) and which part of the stream this is. A connection that opens while an
  // item is on is told it with its first state; one that opens with none on is told nothing.
  const applied: { participation: Participation | null; cohostMuted: boolean; directionMuted: boolean; itemId: string | null } = { participation: null, cohostMuted: false, directionMuted: false, itemId: null };
  const directed = (state: ShowState) => {
    if (!direct || state.segmentId !== segmentId) return;
    if (state.participation !== applied.participation) {
      applied.participation = state.participation;
      direct({ type: 'participation', mode: state.participation });
    }
    if (state.cohostMuted !== applied.cohostMuted) {
      applied.cohostMuted = state.cohostMuted;
      direct({ type: 'cohost-mute', on: state.cohostMuted });
    }
    if (state.directionMuted !== applied.directionMuted) {
      applied.directionMuted = state.directionMuted;
      direct({ type: 'direction-mute', on: state.directionMuted });
    }
    const itemId = state.itemId ?? null;
    if (itemId !== applied.itemId) {
      const segment = shows().get(showId).rundown.segments.find((s) => s.id === segmentId);
      const item = itemId ? segment?.plan?.items.find((one) => one.id === itemId) : null;
      // (An item the show no longer has cannot be told: the next change is.)
      if (itemId && !item) return;
      applied.itemId = itemId;
      const plan = segment?.plan;
      direct({
        type: 'item',
        item: item ? briefOf(item) : null,
        ...(segment && plan ? { segment: { title: segment.title, type: plan.type, ...(plan.notes ? { notes: plan.notes } : {}) } } : {}),
      });
    }
  };
  // The show's state goes out after whatever event is being sent now, never in the middle of it.
  const tell = (state: ShowState) =>
    queueMicrotask(() => {
      safely(() => send(state));
      safely(() => directed(state));
    });
  return (event) => {
    safely(() => liveWatch.event(id, event));
    if (event.type === 'show') return;
    // Attached on the session's first event, when its line to the studio is certainly open.
    if (!tried) {
      tried = true;
      safely(() => {
        attached = shows().attach(showId, segmentId, tell);
      });
    }
    if (attached) safely(() => attached!.event(event));
  };
}

/** Whether a live session belongs to a show, so its chat is held to the show's budget. */
export const inShow = (params: URLSearchParams) => SHOW_ID.test(params.get('show') ?? '');

/** A chat line, through the desk: what the session may do with it. `gated` is the session's own gate's say. */
export function checkChat(line: ChatLine, params: URLSearchParams, gated: () => boolean = () => true): ChatVerdict {
  const show = inShow(params);
  return chatDesk.heard(line, { budget: show ? SHOW_CHAT_BUDGET : null, gated, show });
}

// ---------- Health ----------

const samples = new Map<string, RecordingSample>();

/** The studio's recording, by its session id: how much is written, and when that last grew. */
function sampleRecording(sessionId: string | null, now: number): RecordingSample | null {
  if (!sessionId) return null;
  const session = getSession(sessionId);
  const before = samples.get(sessionId);
  if (!session) return { sessionId, open: false, bytes: before?.bytes ?? 0, grewAt: before?.grewAt ?? null, startedAt: before?.startedAt ?? now };
  let bytes = 0;
  for (const track of session.tracks.values()) bytes += track.bytes;
  const sample: RecordingSample = { sessionId, open: true, bytes, grewAt: before ? (bytes > before.bytes ? now : before.grewAt) : bytes > 0 ? now : null, startedAt: before?.startedAt ?? Date.parse(session.createdAt) };
  samples.set(sessionId, sample);
  if (samples.size > 20) samples.delete(samples.keys().next().value!);
  return sample;
}

async function freeBytes(): Promise<number | null> {
  try {
    const stats = await fsp.statfs(projectsDir);
    return stats.bavail * stats.bsize;
  } catch {
    return null;
  }
}

type Fetch = Parameters<typeof readDestinations>[1];
let destinationsRead: { at: number; list: Destination[] | null } | null = null;
/** Restream's destinations, read at most once a minute, and only when the creator is signed in. */
export async function destinations(doFetch: Fetch = (url, init) => fetch(url, init) as unknown as ReturnType<Fetch>, now = Date.now()): Promise<Destination[] | null> {
  if (destinationsRead && now - destinationsRead.at < 60_000) return destinationsRead.list;
  let list: Destination[] | null = null;
  try {
    const status = await restreamStatus(now);
    const token = status.connected ? await restreamToken() : null;
    list = token ? await readDestinations(token, doFetch) : null;
  } catch {
    list = null;
  }
  destinationsRead = { at: now, list };
  return list;
}

/** Every health line, gathered now. `recording` is the studio's capture session, when it has one. */
export async function gatherHealth(recording: string | null, options: { destinations?: () => Promise<Destination[] | null> } = {}): Promise<HealthState[]> {
  const now = Date.now();
  const control = engineObs();
  const sample = sampleRecording(recording, now);
  const rate = sample?.open && sample.bytes > 0 && now > sample.startedAt ? sample.bytes / ((now - sample.startedAt) / 1000) : null;
  const [free, restream, list] = await Promise.all([freeBytes(), restreamStatus(now).catch(() => null), (options.destinations ?? (() => destinations()))().catch(() => null)]);
  return [
    ...(control ? control.health() : obsOffHealth(now)),
    recordingHealth(sample, now),
    diskHealth(free, now, rate),
    ...liveWatch.health(now),
    chatHealth(chatDesk.reader(), liveWatch.count(), now),
    restreamHealth(restream, now),
    ...destinationHealth(list, now),
    spendingHealth(now),
  ];
}
