import type { ReviewCard } from '@yapped/shared';

/**
 * The Review tab's decisions, kept apart from its markup so they can be tested on their own (the engine's
 * review test runs them). The shapes are what /api/review/show answers (engine/src/review/view.ts).
 */

export interface Span {
  startSec: number;
  endSec: number;
}

export interface RevisionView {
  n: number;
  editId: string;
  by: 'producer' | 'creator';
  at: string;
  parent?: number;
  note?: string;
  startSec: number;
  endSec: number;
  spans: Span[];
  durationSec: number;
  state: 'ready' | 'unrendered' | 'queued' | 'building' | 'rendering' | 'failed';
  error?: string;
  title?: string;
  titleWas?: string;
  kept?: Span[];
  url: string | null;
  current: boolean;
}

export interface QueueEntryView {
  id: string;
  kind: 'moment' | 'segment';
  title: string;
  status: 'proposed' | 'alternative' | 'below-bar' | 'not-selected';
  evidence: string;
  source: { sessionId: string; showId: string | null; segmentId: string; windows: string[]; spans: Span[]; events: string[] };
  rationale: { why: string; review?: { hook: number; payoff: number; clarity: number; conflict: number; note: string }; marked?: number; reasons?: string[]; observed: string[] };
  lineage: { sameExchangeAs: { id: string; share: number; note: string }[]; alternativeTo?: string; inSegment?: string; contains?: string[]; editId?: string };
  durationSec: number;
}

export interface ClipView {
  entry: QueueEntryView;
  current: number;
  revisions: RevisionView[];
  history: { at: string; action: string; n: number; detail: string }[];
  approveKey: string | null;
  notApprovable?: string;
  source: { fromSec: number; toSec: number; fileOffsetSec: number } | null;
}

export interface ShowView {
  sessionId: string;
  title: string;
  showId: string | null;
  durationSec: number;
  segments: { id: string; title: string; kind: string; startSec: number; endSec: number; status?: string; windows: number; video: string | null; offered: boolean }[];
  chapters: { atSec: number; title: string; clock: string }[];
  youtubeChapters: boolean;
  counts: { proposed: number; alternatives: number; belowBar: number; segments: number; windows: number };
  nothing?: string;
  source: { url: string; kind: 'preview' | 'camera'; offsetSec: number } | null;
  clips: ClipView[];
  producing: { status: string; step: string } | null;
  work: { pending: string[]; running: boolean; waitingForStudio: boolean };
  unreadable: string[];
}

export interface ShowSummary {
  sessionId: string;
  title: string;
  showId: string | null;
  durationSec: number;
  counts: ShowView['counts'];
  nothing?: string;
  producing: { status: string; step: string } | null;
  revised: number;
}

export interface Captions {
  caption: string;
  youtubeTitle: string;
  youtubeDescription: string;
}

/** A clock for a time in a long recording: 1:02:03, or 2:03.5 under an hour. */
export function clock(sec: number, tenths = false): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = s % 60;
  const ss = tenths ? rest.toFixed(1).padStart(4, '0') : String(Math.floor(rest)).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** The current revision of a clip. */
export const currentRevision = (clip: ClipView): RevisionView => clip.revisions.find((r) => r.current) ?? clip.revisions[0]!;

/** Where the current revision starts and ends: what the boundary editor opens with. */
export function clipBounds(clip: ClipView): Span {
  const r = currentRevision(clip);
  return { startSec: r.startSec, endSec: r.endSec };
}

const r2 = (sec: number) => Math.round(sec * 100) / 100;

/**
 * How long a clip would be with new outer boundaries: the stretches between them as they were (the
 * producer's inner cuts stay cut), the first and last moved. The same rule the engine keeps a revision by.
 */
export function lengthWith(spans: Span[], bounds: Span): number {
  const inside = spans.filter((s) => s.endSec > bounds.startSec && s.startSec < bounds.endSec).map((s) => ({ ...s }));
  if (!inside.length) return r2(bounds.endSec - bounds.startSec);
  inside[0]!.startSec = bounds.startSec;
  inside[inside.length - 1]!.endSec = bounds.endSec;
  return r2(inside.reduce((sum, s) => sum + Math.max(0, s.endSec - s.startSec), 0));
}

/** One boundary moved by `by` seconds, kept inside the recording and at least half a second from the other. */
export function nudge(bounds: Span, which: 'start' | 'end', by: number, durationSec: number): Span {
  if (which === 'start') return { startSec: r2(Math.min(Math.max(0, bounds.startSec + by), bounds.endSec - 0.5)), endSec: bounds.endSec };
  return { startSec: bounds.startSec, endSec: r2(Math.max(Math.min(durationSec, bounds.endSec + by), bounds.startSec + 0.5)) };
}

/** The shortest clip a boundary taken from the player may leave; the engine's own floor is higher still. */
export const SHORTEST_SET_SEC = 1;

/**
 * Taking one boundary from where the recording player is: the new boundaries, or why it cannot be taken
 * (so the button says so instead of quietly moving the other boundary). A start past the end, an end
 * before the start, or a clip under a second would be a cut nobody meant.
 */
export function setFromPlayhead(bounds: Span, spans: Span[], which: 'start' | 'end', at: number | null): { bounds: Span } | { why: string } {
  if (at === null) return { why: 'Play or seek the recording to take a time from it' };
  const t = r2(at);
  const next = which === 'start' ? { startSec: t, endSec: bounds.endSec } : { startSec: bounds.startSec, endSec: t };
  if (Math.abs((which === 'start' ? bounds.startSec : bounds.endSec) - t) < 0.05) return { why: `The ${which} is already there` };
  if (which === 'start' && t >= bounds.endSec) return { why: `The playhead is after the end (${clock(bounds.endSec, true)})` };
  if (which === 'end' && t <= bounds.startSec) return { why: `The playhead is before the start (${clock(bounds.startSec, true)})` };
  if (lengthWith(spans, next) < SHORTEST_SET_SEC) return { why: `That leaves under ${SHORTEST_SET_SEC} s` };
  return { bounds: next };
}

/**
 * What one batch approval (publication authorization) sends from the Review tab: the same items the
 * Publishing tab sends, for the clips whose current revision can be approved and whose cut Joel approved
 * editorially, to the destinations he ticked that its Publishing card offers as approvable, with a caption
 * and a title written. Approving the cut alone sends nothing.
 */
export function reviewChoices(clips: Pick<ClipView, 'entry' | 'approveKey'>[], cards: ReviewCard[], chosen: Record<string, string[]>, words: Record<string, Captions>) {
  const out: { sessionId: string; editId: string; captions: Captions; destinationIds: string[] }[] = [];
  for (const clip of clips) {
    if (!clip.approveKey) continue;
    const card = cards.find((c) => c.key === clip.approveKey);
    if (!card || card.editorial?.state !== 'approved') continue;
    const allowed = new Set(card.targets.filter((t) => t.approvable).map((t) => t.destinationId));
    const destinationIds = (chosen[clip.entry.id] ?? []).filter((id) => allowed.has(id));
    const captions = words[clip.entry.id] ?? card.captions;
    if (!destinationIds.length || !captions.caption.trim() || !captions.youtubeTitle.trim()) continue;
    out.push({ sessionId: card.sessionId, editId: card.editId, captions, destinationIds });
  }
  return out;
}

/** The words a clip's approval starts with: the ones last used for it, else its title for both. */
export function startingWords(clip: Pick<ClipView, 'entry' | 'revisions'>, card: ReviewCard | undefined): Captions {
  if (card && (card.captions.caption.trim() || card.captions.youtubeTitle.trim())) return card.captions;
  const title = (clip.revisions.find((r) => r.current)?.title ?? clip.entry.title).slice(0, 100);
  return { caption: title, youtubeTitle: title, youtubeDescription: '' };
}

export const STATE_WORD: Record<RevisionView['state'], string> = {
  ready: 'ready',
  unrendered: 'not rendered',
  queued: 'waiting for the studio to be free',
  building: 'building the edit',
  rendering: 'rendering',
  failed: 'failed',
};

/**
 * The link a player keeps: the one it already has while it points at the same file and still has more
 * than half an hour to run, so reading the show again (every few seconds while a revision renders) never
 * changes a player's src, which would reload it and lose Joel's place in it.
 */
export function steadyLink(had: string | null, given: string | null, now = Date.now()): string | null {
  if (!had || !given) return given;
  const [hadPath, hadQuery = ''] = had.split('?');
  const [givenPath] = given.split('?');
  if (hadPath !== givenPath) return given;
  const expires = Number(new URLSearchParams(hadQuery).get('e'));
  return Number.isFinite(expires) && expires * 1000 - now > 30 * 60_000 ? had : given;
}
