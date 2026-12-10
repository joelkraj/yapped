import type { PresetId, Segment, ShowState } from '@yapped/shared';
import { onLiveEvent, setProductionParam } from './bus';

/**
 * A show's segments, from the studio's side: one live connection per segment, one capture for the
 * whole show.
 *
 * The engine decides when a segment changes (only at a legal boundary: see engine/src/show/shows.ts) and
 * tells the open connection. This then finishes that connection, so its part of the cohost's voice and
 * events is written, and opens the next one with `show=<id>&segment=<id>` (and the brief and preset for a
 * challenge). The camera and mic go on recording throughout: the capture never hears of segments. A
 * connection that drops on its own is opened again for the same segment, a few times. If it keeps
 * dropping, or cannot be opened at all, while the capture is running, the show goes solo: the recording
 * and the camera carry on, the desk says so, and the voice is tried again every minute (or at once with
 * Retry). A break segment holds no voice connection at all, so nothing is billed while it runs.
 *
 * Nothing happens unless a show is armed. Without one, Start, End and a dropped session are as they were.
 */

export interface ArmedShow {
  showId: string;
  segments: Segment[];
  presets: Record<string, PresetId>;
}

/** What Live.tsx lends the flow: the live connection and the recording, never anything else. */
export interface SegmentHost {
  /** Open the live connection for a segment, with the production parameters already set. The capture is left as it is. */
  open(deckId: string): Promise<void>;
  /** Finish the open live connection (its part of the recording is written). The capture is left running. */
  close(): Promise<void>;
  /** End the recording, as End does. */
  end(): Promise<void>;
  /** Whether a live connection is open now. */
  liveOpen(): boolean;
  /** Whether the recording (the capture) is running now. */
  capturing(): boolean;
  /** Something went wrong that the creator should see. */
  problem(text: string): void;
  /** The show has gone solo (Gremlin's voice is down, the recording carries on), or the voice is back. */
  solo?(on: boolean, why: string): void;
}

/** How the flow waits (a timer the tests can drive by hand). */
export interface FlowTimer {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimer: FlowTimer = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** A segment that holds a live voice connection. A break holds none. */
export const needsVoice = (segment: Segment | null): boolean => segment?.kind !== 'break';

/** How many times a dropped connection is opened again within REOPEN_WINDOW_MS before the show stops trying. */
const REOPENS = 3;
const REOPEN_WINDOW_MS = 2 * 60_000;
/** How often a solo show tries Gremlin's voice again. */
export const SOLO_RETRY_MS = 60_000;

export function createSegmentFlow(now: () => number = () => Date.now(), timer: FlowTimer = realTimer) {
  let host: SegmentHost | null = null;
  let armed: ArmedShow | null = null;
  /** The segment whose connection is open (or about to be). */
  let openSegment: string | null = null;
  /** The segment the show is on, as last told. */
  let wanted: string | null = null;
  let showOver = false;
  let switching = false;
  /** The creator ended the session (End): the connection closing now is the end, not a drop to reopen. */
  let ending = false;
  /** A session that was already open when the show was armed: it is not the show's, and is never reopened as one. */
  let foreign = false;
  let reopenedAt: number[] = [];
  /** Why no live connection is open while the show runs on: a break holds none, solo means the voice is down. */
  let voiceless: null | 'break' | 'solo' = null;
  let retryTimer: unknown = null;

  const segment = (id: string | null) => (armed && id ? (armed.segments.find((s) => s.id === id) ?? null) : null);

  /** The next connection's address: the show, the segment, and for a challenge its brief and preset. */
  const paramsFor = (id: string | null) => {
    const s = segment(id);
    setProductionParam('show', armed && s ? armed.showId : null);
    setProductionParam('segment', s ? s.id : null);
    setProductionParam('brief', s?.kind === 'challenge' ? (s.briefId ?? null) : null);
    setProductionParam('preset', s?.kind === 'challenge' ? (armed?.presets[s.id] ?? null) : null);
  };

  const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

  /** The show's session is running: a connection is open, or the flow is holding none on purpose (a break, or solo). */
  const running = () => !!host && (host.liveOpen() || voiceless !== null);

  const stopRetry = () => {
    if (retryTimer !== null) timer.clear(retryTimer);
    retryTimer = null;
  };
  const scheduleRetry = () => {
    if (retryTimer !== null) return;
    retryTimer = timer.set(() => {
      retryTimer = null;
      void attempt();
    }, SOLO_RETRY_MS);
  };

  /** Leave the voiceless state (the voice is back, or the session is over). */
  const voiced = () => {
    stopRetry();
    const wasSolo = voiceless === 'solo';
    voiceless = null;
    if (wasSolo) host?.solo?.(false, '');
  };

  /** Go solo: the capture carries on with no voice, and the voice is tried again every minute. */
  const solo = (why: string) => {
    voiceless = 'solo';
    host?.solo?.(true, why);
    scheduleRetry();
  };

  /** Hold no connection for a break (and say the voice is not missed: it is meant to be off). */
  const toBreak = () => {
    const wasSolo = voiceless === 'solo';
    stopRetry();
    voiceless = 'break';
    if (wasSolo) host?.solo?.(false, '');
  };

  /** One try at Gremlin's voice for the segment the show is on, while solo. */
  const attempt = async (): Promise<boolean> => {
    if (!armed || !host || ending || voiceless !== 'solo' || switching || showOver) return false;
    if (!host.capturing()) {
      stopRetry();
      return false;
    }
    switching = true;
    let back = false;
    try {
      const target = wanted;
      paramsFor(target);
      openSegment = target;
      if (!needsVoice(segment(target))) {
        toBreak();
        return true;
      }
      await host.open(segment(target)?.deckId ?? '');
      if (ending) await host.close();
      else voiced();
      back = true;
    } catch (err) {
      if (!ending && voiceless === 'solo') {
        host.solo?.(true, `Still offline: ${message(err)}.`);
        scheduleRetry();
      }
    } finally {
      switching = false;
      void settle();
    }
    return back;
  };

  /** Bring the open connection in line with the segment the show is on. One change at a time; the latest wish wins. */
  const settle = async (): Promise<void> => {
    if (switching || ending || foreign || !host || !armed) return;
    if (!running() || (wanted === openSegment && !showOver)) return;
    switching = true;
    try {
      while (armed && !ending && running() && (wanted !== openSegment || showOver)) {
        if (showOver) {
          if (host.liveOpen()) await host.close();
          openSegment = null;
          voiced();
          await host.end();
          return;
        }
        const next = wanted;
        paramsFor(next);
        if (host.liveOpen()) await host.close();
        if (ending) return;
        openSegment = next;
        // A break opens nothing: no voice is billed while it runs. The part after it opens from no connection.
        if (!needsVoice(segment(next))) {
          toBreak();
          continue;
        }
        await host.open(segment(next)?.deckId ?? '');
        // End was pressed while it was opening: the new connection goes too.
        if (ending) await host.close();
        else voiced();
      }
    } catch (err) {
      if (!ending && host.capturing()) solo(`Could not open the next part: ${message(err)}.`);
      else host.problem(`Could not open the next segment: ${message(err)}. The recording is still running; press Start to carry on, or End.`);
    } finally {
      switching = false;
    }
  };

  const flow = {
    /** Lend the flow the live connection and the recording (Live.tsx, once). */
    bind(given: SegmentHost | null) {
      host = given;
    },

    /** Arm a show: the next Start opens its current segment. */
    arm(show: ArmedShow, state: ShowState) {
      armed = { showId: show.showId, segments: show.segments.map((s) => ({ ...s })), presets: { ...show.presets } };
      wanted = state.segmentId;
      showOver = false;
      ending = false;
      // A session open now that is not one of this show's connections stays an ordinary one: the panel says
      // so, and its closing ends it as before. The show starts with the next Start.
      if (host?.liveOpen() && openSegment === null) foreign = true;
      if (!host?.liveOpen()) openSegment = null;
      reopenedAt = [];
      voiced();
      paramsFor(wanted);
    },

    /** Take the show off: the next Start is an ordinary session again. An open connection is left as it is. */
    disarm() {
      voiced();
      armed = null;
      wanted = null;
      showOver = false;
      paramsFor(null);
    },

    armed: () => armed,

    /** The deck the next Start should use, or null to use the one chosen on screen. */
    deck(): string | null {
      if (!armed) return null;
      return segment(wanted)?.deckId ?? '';
    },

    /** Whether the segment the show is on holds a voice connection (false for a break, or with no show). */
    wantsVoice: () => !!armed && needsVoice(segment(wanted)),

    /**
     * Start could not open Gremlin's voice (or the show is on a break), but the capture is running: the show
     * carries on without a connection. False when that is not possible (no show armed, or no recording), so
     * the session ends as before.
     */
    goSolo(why: string): boolean {
      if (!armed || !host || !host.capturing()) return false;
      // A Start begins afresh.
      ending = false;
      foreign = false;
      openSegment = wanted;
      paramsFor(wanted);
      if (!needsVoice(segment(wanted))) toBreak();
      else solo(why);
      return true;
    },

    /** One try at the voice now (the desk's Retry). True when it came back. */
    retry: () => attempt(),

    /** The show's state, from its event on the open connection or from the panel's look at the engine. */
    async onState(state: ShowState, segments?: Segment[]) {
      if (!armed || state.showId !== armed.showId) return;
      // A reorder changes which segment comes next, never the one that is on.
      if (segments) armed.segments = segments.map((s) => ({ ...s }));
      wanted = state.segmentId;
      showOver = state.segmentId === null && state.segmentIndex >= armed.segments.length;
      // The first connection of a session says which segment it was opened for (not one that was open before the show was armed).
      if (openSegment === null && host?.liveOpen() && !switching && !foreign && !ending) openSegment = wanted;
      if (!host?.liveOpen()) paramsFor(wanted);
      await settle();
    },

    /** Live.tsx's first connection of a session has opened, for this segment. */
    opened() {
      // A Start begins afresh. (A segment's connection opened by the flow itself does not: End may have
      // been pressed while it was being made.)
      if (!switching) {
        foreign = false;
        ending = false;
        voiced();
      }
      if (armed) openSegment = wanted;
    },

    /**
     * The creator is ending the session (End, or stopping an unrecorded one): the connection that closes
     * next is not reopened and no segment is opened after it. The next Start begins again.
     */
    ending() {
      ending = true;
      openSegment = null;
      voiced();
    },

    /** Whether a show is changing segment now (its connection closing is not the session ending). */
    switching: () => switching,

    /**
     * The live connection has closed. True when the show carries on with the capture running: it is
     * changing segment, or it is opening a dropped connection again. False when the session ends as before.
     */
    closed(): boolean {
      if (ending) return false;
      if (foreign) {
        foreign = false;
        return false;
      }
      if (switching) return true;
      if (!armed || !host || showOver || openSegment === null) return false;
      const at = now();
      reopenedAt = reopenedAt.filter((t) => at - t < REOPEN_WINDOW_MS);
      if (reopenedAt.length >= REOPENS) {
        // With the capture running the show carries on solo, and the voice is tried again every minute.
        if (host.capturing()) {
          solo('The live connection keeps dropping.');
          return true;
        }
        host.problem('The live connection keeps dropping, so the show has stopped reopening it.');
        return false;
      }
      reopenedAt.push(at);
      const again = openSegment;
      paramsFor(again);
      switching = true;
      // (After the close has finished unwinding: the connection being closed is still being torn down.)
      void Promise.resolve()
        .then(async () => {
          if (ending) return;
          await host!.open(segment(again)?.deckId ?? '');
          if (ending) await host!.close();
        })
        .catch((err: unknown) => {
          if (!ending && host!.capturing()) solo(`The connection dropped and could not be opened again: ${message(err)}.`);
          else host!.problem(`The connection dropped and could not be opened again: ${message(err)}. The recording is still running.`);
        })
        .finally(() => {
          switching = false;
          void settle();
        });
      return true;
    },

    /** For tests. */
    state: () => ({ armed: armed?.showId ?? null, openSegment, wanted, showOver, switching, ending, foreign, voiceless }),
  };
  return flow;
}

export type SegmentFlow = ReturnType<typeof createSegmentFlow>;

/** The studio's one segment flow, told of every show event on the live connection. */
export const showFlow = createSegmentFlow();
onLiveEvent((event) => {
  if (event.type === 'show') void showFlow.onState(event.state);
});
