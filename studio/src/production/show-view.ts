import type { HealthState, Participation, PreflightReport, PresetId, ProgramScene, Rundown, Segment, ShowState } from '@yapped/shared';

/**
 * What the Show panel shows, worked out in plain functions (the studio has no test runner of its own: the
 * engine's tests read this file). The panel itself is in ShowPanel.tsx.
 */

export const SCENES: { id: ProgramScene; label: string }[] = [
  { id: 'challenge', label: 'Challenge' },
  { id: 'conversation', label: 'Conversation' },
  { id: 'chat', label: 'Chat' },
  { id: 'react', label: 'React' },
  { id: 'break', label: 'Break' },
  { id: 'ending', label: 'Ending' },
];

export const PARTICIPATIONS: Participation[] = ['active', 'occasional', 'listening', 'offstage'];

/**
 * What the engine needs to hear before it starts a stream (engine/src/show/obs.ts, CONFIRM_STREAM). It is
 * only sent by the Start broadcast button, after its own confirm.
 */
export const STREAM_CONFIRM = 'start the public stream now';

/** A show as the engine sends it to the panel (engine/src/show/routes.ts). */
export interface ShowView {
  ok: boolean;
  said: string;
  budgetSec: number | null;
  connections: number;
  show: {
    rundown: Rundown;
    state: ShowState;
    begunAt: number | null;
    endedAt: number | null;
    progress: Record<string, { status: 'pending' | 'current' | 'done' | 'skipped'; startedAt?: number; endedAt?: number; extendedSec?: number; connections?: number }>;
    pending: { by: 'creator' | 'automation'; waiting?: string } | null;
    controlled: boolean;
    autoAdvance: boolean;
    rehearsal: boolean;
    presets: Record<string, PresetId>;
  };
}

export interface ShowSummary {
  showId: string;
  title: string;
  createdAt: number;
  endedAt: number | null;
  segmentId: string | null;
}

export interface Destination {
  id: string;
  name: string;
  platform: string;
  enabled: boolean;
}

export interface PreflightView extends PreflightReport {
  canStart: boolean;
  blockers: string[];
  destinations: Destination[] | null;
}

export interface ChatCandidate {
  id: string;
  who: string;
  text: string;
  platform?: string;
  gift?: string;
  at: number;
  flags: string[];
  status: 'waiting' | 'shown' | 'dismissed';
}

const clock = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
};

/** The segment on now against its budget: "3:10 of 10:00", "1:20 over", or just the time with no budget. */
export function budgetLine(view: ShowView, now: number): { text: string; over: boolean } | null {
  const { state } = view.show;
  if (!state.segmentId || view.show.endedAt !== null) return null;
  // Before its first connection a segment's clock has not started.
  if (!view.show.progress[state.segmentId]?.connections) return { text: view.budgetSec ? `${clock(view.budgetSec)} budget, not started` : 'not started', over: false };
  const elapsed = (now - state.startedAt) / 1000;
  if (!view.budgetSec) return { text: clock(elapsed), over: false };
  if (elapsed > view.budgetSec) return { text: `${clock(elapsed - view.budgetSec)} over ${clock(view.budgetSec)}`, over: true };
  return { text: `${clock(elapsed)} of ${clock(view.budgetSec)}`, over: false };
}

/** The rows of the rundown, in order, with what can be done to each. */
export function rundownRows(view: ShowView): { segment: Segment; status: string; current: boolean; canSkip: boolean; canExtend: boolean; canMove: boolean }[] {
  const over = view.show.endedAt !== null;
  const begun = view.show.state.segmentIndex >= 0;
  return view.show.rundown.segments.map((segment) => {
    const status = view.show.progress[segment.id]?.status ?? 'pending';
    return {
      segment,
      status,
      current: status === 'current',
      canSkip: !over && begun && (status === 'pending' || status === 'current'),
      canExtend: !over && !!segment.budgetSec && (status === 'pending' || status === 'current'),
      canMove: !over && status === 'pending',
    };
  });
}

/** The segments still to come with one of them moved up or down: the order the engine's reorder takes. */
export function movedOrder(view: ShowView, segmentId: string, by: -1 | 1): string[] | null {
  const pending = view.show.rundown.segments.filter((s) => (view.show.progress[s.id]?.status ?? 'pending') === 'pending').map((s) => s.id);
  const at = pending.indexOf(segmentId);
  const to = at + by;
  if (at < 0 || to < 0 || to >= pending.length) return null;
  [pending[at], pending[to]] = [pending[to]!, pending[at]!];
  return pending;
}

/** A health chip's colour: only 'ok' is green. Unknown and stale are their own colour, never green. */
export function chipTone(state: HealthState['state']): 'good' | 'warn' | 'bad' | 'unknown' {
  if (state === 'ok') return 'good';
  if (state === 'degraded') return 'warn';
  if (state === 'down') return 'bad';
  return 'unknown';
}

/** A chip's name: the component, and which one for a destination. */
export function chipName(line: HealthState, destinations: Destination[] | null = null): string {
  const names: Record<string, string> = { 'obs-output': 'OBS output', 'obs-control': 'OBS control', recording: 'Recording', disk: 'Disk', voice: 'Voice', listening: 'Listening', chat: 'Chat', restream: 'Restream', destination: 'Destinations', program: 'Program', producer: 'Producer', spending: 'Spending' };
  if (line.component === 'destination' && line.id) return destinations?.find((d) => d.id === line.id)?.name ?? `Destination ${line.id}`;
  return names[line.component] ?? line.component;
}

/**
 * Whether the Start broadcast button may be pressed: the engine's preflight has passed just now, OBS
 * control is connected and OBS has stream settings, the show is out of rehearsal, and the person has
 * ticked that they mean it. The engine checks all of it again when it is pressed.
 */
export function broadcastAllowed(preflight: PreflightView | null, show: ShowView | null, ticked: boolean, now: number): boolean {
  if (!preflight || !show || !ticked) return false;
  if (show.show.rehearsal) return false;
  if (now - Date.parse(preflight.at) > 60_000) return false;
  const ok = (id: string) => preflight.items.find((item) => item.id === id)?.state === 'ok';
  return preflight.canStart && ok('obs-control') && ok('stream-settings');
}

/** A blank rundown row for the builder. */
export interface DraftSegment {
  kind: Segment['kind'];
  title: string;
  deckId: string;
  budgetMin: string;
  participation: Participation;
}

export const blankSegment = (kind: Segment['kind'] = 'conversation'): DraftSegment => ({ kind, title: '', deckId: '', budgetMin: '', participation: kind === 'break' ? 'offstage' : 'active' });

/** The builder's rows as the engine's new-show request. */
export function newShowRequest(title: string, rows: DraftSegment[], preset: PresetId | ''): { title: string; segments: unknown[]; presets: Record<string, PresetId> } {
  const presets: Record<string, PresetId> = {};
  const segments = rows.map((row, i) => {
    const id = `${row.kind}-${i + 1}`;
    if (row.kind === 'challenge' && preset) presets[id] = preset;
    const minutes = Number(row.budgetMin);
    return {
      id,
      kind: row.kind,
      title: row.title.trim() || undefined,
      ...(row.kind === 'challenge' && row.deckId ? { deckId: row.deckId } : {}),
      ...(row.budgetMin.trim() && Number.isFinite(minutes) && minutes > 0 ? { budgetSec: Math.round(minutes * 60) } : {}),
      participation: row.participation,
    };
  });
  return { title: title.trim(), segments, presets };
}
