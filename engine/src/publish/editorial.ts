import type { EditorialRecord, EditorialState, ReviewSection } from '@yapped/shared';
import { UserError } from '../http-util.js';
import { sha256 } from './outbox.js';
import type { JsonStore } from './store.js';

/**
 * Editorial approval, kept apart from publication authorization.
 *
 * Editorial approval is Joel saying a cut is good. It is a record of its own, for the exact render he saw
 * (path, size and the time it was written), and it sends nothing. Publication authorization is Joel saying
 * where and when it may go: that is the outbox (posting.ts), one item per destination. The Publishing and
 * Review tabs only authorize a cut whose current render is editorially approved, and no rule ever gives
 * editorial approval: autopilot's posts are authorized by its rule, and say so.
 *
 * One record per cut, `editorial/<id>.json` in the publishing store; approving again or withdrawing writes
 * it over, with the time.
 */

export const editorialId = (key: string) => `ed-${sha256(key).slice(0, 24)}`;
const fileOf = (key: string) => `editorial/${editorialId(key)}.json`;

export interface Rendered {
  /** Inside the projects folder, forward slashes. */
  path: string;
  bytes: number;
  /** When the file was written, ISO. */
  mtime: string;
}

export const sameRender = (a: Rendered, b: Rendered) => a.path === b.path && a.bytes === b.bytes && Math.abs(Date.parse(a.mtime) - Date.parse(b.mtime)) < 1000;

export function readEditorial(store: JsonStore, key: string): Promise<EditorialRecord | undefined> {
  return store.read<EditorialRecord>(fileOf(key));
}

/** Every editorial record, by key. */
export async function allEditorial(store: JsonStore): Promise<Map<string, EditorialRecord>> {
  const { records } = await store.list<EditorialRecord>('editorial');
  return new Map(records.filter((r) => r?.v === 1 && typeof r.key === 'string').map((r) => [r.key, r]));
}

/** How a cut stands editorially, for the render it has now. */
export function editorialState(record: EditorialRecord | undefined, now: Rendered): { state: EditorialState; at?: string } {
  if (!record || record.state !== 'approved') return { state: 'waiting' };
  return sameRender(record.revision, now) ? { state: 'approved', at: record.at } : { state: 'stale', at: record.at };
}

/** Joel approves a cut, or takes his approval back. Withdrawing does not touch anything already authorized. */
export async function setEditorial(
  store: JsonStore,
  input: { key: string; sessionId: string; editId: string; section: ReviewSection; revision: Rendered; approved: boolean; via?: EditorialRecord['via']; note?: string },
  now = Date.now(),
): Promise<EditorialRecord> {
  if (!input.key || !input.sessionId || !input.editId) throw new UserError('Which cut?');
  const record: EditorialRecord = {
    v: 1,
    key: input.key,
    sessionId: input.sessionId,
    editId: input.editId,
    section: input.section,
    state: input.approved ? 'approved' : 'withdrawn',
    by: 'creator',
    via: input.via ?? 'review',
    revision: input.revision,
    at: new Date(now).toISOString(),
    ...(input.note?.trim() ? { note: input.note.trim().slice(0, 300) } : {}),
  };
  await store.update<EditorialRecord>(fileOf(input.key), () => record);
  return record;
}

/**
 * The review section of a cut: the full episode; a Short the editor picked (or Joel's trim of one, `<id>-r<k>`);
 * otherwise an edit cut by hand (or left from an earlier edit of the session), reviewed apart from the picks.
 * Segment videos are named by the long-show review, not here.
 */
export function sectionFor(editId: string, listed: (id: string) => boolean): ReviewSection {
  if (editId === 'episode') return 'episodes';
  if (listed(editId)) return 'shorts';
  const base = /^(.+)-r\d+$/.exec(editId)?.[1];
  return base && listed(base) ? 'shorts' : 'manual';
}
