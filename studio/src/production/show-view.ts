import type { HealthState, ItemStatus, Participation, PreflightReport, PresetId, ProgramScene, PublicItem, Rundown, Segment, ShowState, StreamItem } from '@yapped/shared';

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
    /** Where each item of the show stands, by item id. A show made before items existed has none. */
    items?: Record<string, ItemProgressView>;
    /** The local day it was made for (YYYY-MM-DD), when it was made for one. */
    day?: string;
    purpose?: 'run-through' | 'tonight';
  };
  /**
   * Each item as viewers may see it named, by item id (engine/src/show/items.ts publicItem): an item
   * whose words are held back is named only by what it is and where it is from. The watch window is
   * only ever given these words.
   */
  publicItems?: Record<string, PublicItem>;
}

/** Where one item stands, as the show record keeps it. */
export interface ItemProgressView {
  status: ItemStatus;
  startedAt?: number;
  endedAt?: number;
  /** Why its words are held back from Gremlin and the program: 'instruction', 'abuse' or 'personal'. */
  held?: string[];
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
  /** Where it was said; null when it must not be named (the Twitch rule). */
  platform?: string | null;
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

// ---------- A stream part's items (the stream desk, StreamDesk.tsx) ----------

/** Whether a show was made with stream parts: any segment carries a plan. The stream desk is shown for these. */
export const hasStreamPlan = (view: ShowView | null): boolean => !!view && view.show.rundown.segments.some((segment) => !!segment.plan);

/** The segment on now, or null before the show begins and after it ends. */
export function currentSegment(view: ShowView): Segment | null {
  const id = view.show.state.segmentId;
  if (!id || view.show.endedAt !== null) return null;
  return view.show.rundown.segments.find((segment) => segment.id === id) ?? null;
}

/** The item on now, or null when none is (or it is not in this view yet). */
export function currentItem(view: ShowView): StreamItem | null {
  const id = view.show.state.itemId;
  if (!id) return null;
  return currentSegment(view)?.plan?.items.find((item) => item.id === id) ?? null;
}

/** Why an item's words are held, in plain words, from the store's flags; null when nothing is held. */
export function heldNote(held: readonly string[] | undefined): string | null {
  if (!held?.length) return null;
  const words: Record<string, string> = { instruction: 'reads like an instruction', abuse: 'abuse', personal: 'personal details' };
  return `held: ${held.map((flag) => words[flag] ?? flag).join(' / ')}`;
}

export interface ItemRow {
  item: StreamItem;
  status: ItemStatus;
  current: boolean;
  /** "held: reads like an instruction / personal details", when the store held some of its words back. */
  held: string | null;
}

/** The items of the segment on now, in order, with where each stands. Empty when no segment is on. */
export function itemRows(view: ShowView): ItemRow[] {
  const items = currentSegment(view)?.plan?.items ?? [];
  return items.map((item) => {
    const progress = view.show.items?.[item.id];
    const current = view.show.state.itemId === item.id;
    return { item, status: current ? 'current' : (progress?.status ?? 'pending'), current, held: heldNote(progress?.held) };
  });
}

/** What may be done to one item row now. Every one of them is checked again by the engine. */
export interface RowAllowed {
  /** Put it on by hand. */
  putOn: boolean;
  skip: boolean;
  cannotShow: boolean;
  /** Put an item that was left out, or could not be shown, back on the list. */
  backOnList: boolean;
  /** Its timed beats can be cued in the player: it is on and it is a clip. */
  cue: boolean;
}

/** Whether the show is on (begun and not over), so its items can be worked. */
const onAir = (view: ShowView) => view.show.endedAt === null && view.show.state.segmentIndex >= 0 && view.show.state.segmentId !== null;

export function allowed(view: ShowView, row: ItemRow): RowAllowed {
  const on = onAir(view);
  const waiting = row.status === 'pending' || row.status === 'current';
  return {
    putOn: on && !row.current,
    skip: on && waiting,
    cannotShow: on && waiting,
    backOnList: on && (row.status === 'skipped' || row.status === 'unshowable'),
    cue: on && row.current && !!row.item.embed && (row.item.beats ?? []).some((beat) => beat.atSec !== undefined),
  };
}

/** Whether Next item and Previous may be pressed: the show is on and the part on now has items. */
export const canStep = (view: ShowView): boolean => onAir(view) && (currentSegment(view)?.plan?.items.length ?? 0) > 0;

/**
 * The parts a find from the desk can be added to: a talk part (never a game or a break) that is not over.
 * The part on now comes first when it is one of them.
 */
export function addTargets(view: ShowView): Segment[] {
  if (view.show.endedAt !== null) return [];
  const open = view.show.rundown.segments.filter((segment) => {
    const status = view.show.progress[segment.id]?.status ?? 'pending';
    return segment.kind !== 'challenge' && segment.kind !== 'break' && status !== 'done' && status !== 'skipped';
  });
  const now = view.show.state.segmentId;
  return [...open.filter((s) => s.id === now), ...open.filter((s) => s.id !== now)];
}
