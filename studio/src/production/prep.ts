import { useEffect, useState } from 'react';
import type { DeckCheck, DirectorCue, EditorialMarker, HealthState, LiveEvent, ShowState } from '@yapped/shared';
import { onLiveEvent, setProductionParam } from './bus';

/**
 * The plain logic behind the production panels, kept out of the components so it can be tested from
 * engine/test (the studio has no test runner of its own).
 */

/** Why Start is held back, or null. Only a block holds it, and only for a produced recording: an ordinary session starts as it always has. */
export function startBlockReason(checks: readonly DeckCheck[], produced: boolean): string | null {
  if (!produced) return null;
  const blocks = checks.filter((check) => check.severity === 'block');
  if (!blocks.length) return null;
  return `Fix before recording: ${[...new Set(blocks.map((check) => check.message))].join(' ')}`;
}

/** What the next session's address carries: a brief (which names its own preset), a preset alone, or neither. */
export function productionChoice(choice: { preset: string; briefId: string }): { preset: string | null; brief: string | null } {
  if (choice.briefId) return { preset: null, brief: choice.briefId };
  if (choice.preset) return { preset: choice.preset, brief: null };
  return { preset: null, brief: null };
}

/** Set the next session's production parameters from the choice. */
export function applyProductionChoice(choice: { preset: string; briefId: string }): void {
  const next = productionChoice(choice);
  setProductionParam('preset', next.preset);
  setProductionParam('brief', next.brief);
}

/**
 * The edit to send for a plan: only the fields the creator changed. The draft starts from the brief as
 * they may see it, which for a blind or outline creator has every sentence naming an item or the hidden
 * category taken out; sent whole, that cut-down text would be written over the producer's full plan
 * (and an emptied field would stop the save).
 */
export function changedFields(shown: Readonly<Record<string, unknown>>, draft: Readonly<Record<string, string>>, fields: readonly string[]): Record<string, string> {
  const edit: Record<string, string> = {};
  for (const field of fields) {
    const now = draft[field];
    if (now !== undefined && now !== (shown[field] ?? '')) edit[field] = now;
  }
  return edit;
}

/** Whole seconds a cue has left on the monitor; 0 once it has expired. */
export const cueSecondsLeft = (cue: Pick<DirectorCue, 'expiresAt'>, now: number) => Math.max(0, Math.ceil((cue.expiresAt - now) / 1000));

/** A time on the session clock, as m:ss, or '' when the camera has not started. */
export function onSessionClock(atEpochMs: number, startedAtEpochMs: number | null): string {
  if (startedAtEpochMs === null) return '';
  const sec = Math.max(0, Math.round((atEpochMs - startedAtEpochMs) / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

/** What the production panels know of the live session, folded from its events. */
export interface LiveProduction {
  cue: DirectorCue | null;
  show: ShowState | null;
  markers: EditorialMarker[];
  health: HealthState[];
  /** An exclusion was started and not yet ended. */
  excluding: boolean;
}

export const emptyLiveProduction = (): LiveProduction => ({ cue: null, show: null, markers: [], health: [], excluding: false });

/** The panels' state after one event. Lists are kept short: this is a monitor, not the record. */
export function foldLiveEvent(state: LiveProduction, event: LiveEvent): LiveProduction {
  switch (event.type) {
    case 'direction':
      return { ...state, cue: event.cue };
    case 'show':
      return { ...state, show: event.state };
    case 'marker': {
      const markers = [...state.markers, event.marker].slice(-20);
      const excluding = event.marker.kind === 'exclude-start' ? true : event.marker.kind === 'exclude-end' ? false : state.excluding;
      return { ...state, markers, excluding };
    }
    case 'health': {
      const others = state.health.filter((one) => !(one.component === event.health.component && one.id === event.health.id));
      return { ...state, health: [...others, event.health].slice(-12) };
    }
    default:
      return state;
  }
}

/**
 * The live session's production state for a component, from session start to end. One fold per
 * component: each mounts on its own (the strip under Start, the controls, the phone's bar).
 */
export function useLiveProduction(live: boolean): LiveProduction {
  const [state, setState] = useState(emptyLiveProduction);
  useEffect(() => {
    if (!live) {
      setState(emptyLiveProduction());
      return;
    }
    return onLiveEvent((event) => setState((now) => foldLiveEvent(now, event)));
  }, [live]);
  return state;
}

// ---------- Start held back by a deck check ----------

let block: string | null = null;
const blockListeners = new Set<(reason: string | null) => void>();

/** Set (or clear) why Start must wait. */
export function setStartBlock(reason: string | null): void {
  if (reason === block) return;
  block = reason;
  for (const listener of [...blockListeners]) listener(reason);
}

/** Why Start must wait, for the Start button. */
export function useStartBlock(): string | null {
  const [reason, setReason] = useState(block);
  useEffect(() => {
    blockListeners.add(setReason);
    return () => void blockListeners.delete(setReason);
  }, []);
  return reason;
}
