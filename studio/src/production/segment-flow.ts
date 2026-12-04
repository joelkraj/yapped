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
 * connection that drops on its own is opened again for the same segment, a few times, before the show
 * gives up and the recording ends the way any dropped session's does.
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
  /** Something went wrong that the creator should see. */
  problem(text: string): void;
}

/** How many times a dropped connection is opened again within REOPEN_WINDOW_MS before the show stops trying. */
const REOPENS = 3;
const REOPEN_WINDOW_MS = 2 * 60_000;

export function createSegmentFlow(now: () => number = () => Date.now()) {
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

  const segment = (id: string | null) => (armed && id ? (armed.segments.find((s) => s.id === id) ?? null) : null);

  /** The next connection's address: the show, the segment, and for a challenge its brief and preset. */
  const paramsFor = (id: string | null) => {
    const s = segment(id);
    setProductionParam('show', armed && s ? armed.showId : null);
    setProductionParam('segment', s ? s.id : null);
    setProductionParam('brief', s?.kind === 'challenge' ? (s.briefId ?? null) : null);
    setProductionParam('preset', s?.kind === 'challenge' ? (armed?.presets[s.id] ?? null) : null);
  };

  /** Bring the open connection in line with the segment the show is on. One change at a time; the latest wish wins. */
  const settle = async (): Promise<void> => {
    if (switching || ending || foreign || !host || !armed) return;
    if (!host.liveOpen() || (wanted === openSegment && !showOver)) return;
    switching = true;
    try {
      while (armed && !ending && host.liveOpen() && (wanted !== openSegment || showOver)) {
        if (showOver) {
          await host.close();
          openSegment = null;
          await host.end();
          return;
        }
        const next = wanted;
        paramsFor(next);
        await host.close();
        if (ending) return;
        openSegment = next;
        await host.open(segment(next)?.deckId ?? '');
        // End was pressed while it was opening: the new connection goes too.
        if (ending) await host.close();
      }
    } catch (err) {
      host.problem(`Could not open the next segment: ${err instanceof Error ? err.message : String(err)}. The recording is still running; press Start to carry on, or End.`);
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
      paramsFor(wanted);
    },

    /** Take the show off: the next Start is an ordinary session again. An open connection is left as it is. */
    disarm() {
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
        .catch((err: unknown) => host!.problem(`The connection dropped and could not be opened again: ${err instanceof Error ? err.message : String(err)}. The recording is still running.`))
        .finally(() => {
          switching = false;
          void settle();
        });
      return true;
    },

    /** For tests. */
    state: () => ({ armed: armed?.showId ?? null, openSegment, wanted, showOver, switching, ending, foreign }),
  };
  return flow;
}

export type SegmentFlow = ReturnType<typeof createSegmentFlow>;

/** The studio's one segment flow, told of every show event on the live connection. */
export const showFlow = createSegmentFlow();
onLiveEvent((event) => {
  if (event.type === 'show') void showFlow.onState(event.state);
});
