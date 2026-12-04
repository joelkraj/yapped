import type { ApprovalResult, DestinationView, OutboxRow, ReviewCard, ReviewTarget } from '@yapped/shared';

/**
 * The Publishing tab's decisions, kept apart from its markup so they can be tested on their own.
 *
 * The rule throughout: anything not proven is shown as not proven. A destination is only "good" when
 * read-only discovery against Upload-Post found it connected; named-but-unchecked is "unknown", and
 * nothing set up is "not connected".
 */

export type Tone = 'good' | 'unknown' | 'bad';

export function healthTone(d: Pick<DestinationView, 'trusted' | 'health'>): Tone {
  if (d.trusted) return 'good';
  if (['unconfigured', 'disconnected', 'reauth-required'].includes(d.health.state)) return 'bad';
  return 'unknown';
}

export const TONE_WORD: Record<Tone, string> = { good: 'connected', unknown: 'unknown', bad: 'not connected' };

/** The outbox split the way stopping works: what is still here, what Upload-Post holds, what nobody knows, and what is finished. */
export function splitOutbox(rows: OutboxRow[]) {
  return {
    local: rows.filter((r) => r.where === 'local'),
    provider: rows.filter((r) => r.where === 'provider'),
    unknown: rows.filter((r) => r.where === 'unknown'),
    done: rows.filter((r) => r.where === 'done'),
  };
}

/** When a target would go out, with its timezone always said. */
export function whenLabel(t: Pick<ReviewTarget, 'intendedAt' | 'localTime' | 'timezone'>): string {
  if (!t.intendedAt) return `straight away (no posting times; ${t.timezone})`;
  return `${t.localTime ?? t.intendedAt} ${t.timezone}`;
}

export function rowWhen(r: Pick<OutboxRow, 'scheduledAt' | 'localTime' | 'timezone'>): string {
  if (!r.scheduledAt) return 'straight away';
  return `${r.localTime ?? r.scheduledAt} ${r.timezone}`;
}

export interface Captions {
  caption: string;
  youtubeTitle: string;
  youtubeDescription: string;
}

/** What a batch approval sends: only cards with at least one destination chosen, and only destinations that card offers as approvable. */
export function batchFrom(cards: ReviewCard[], chosen: Record<string, string[]>, words: Record<string, Captions>) {
  return cards
    .map((card) => {
      const allowed = new Set(card.targets.filter((t) => t.approvable).map((t) => t.destinationId));
      const destinationIds = (chosen[card.key] ?? []).filter((id) => allowed.has(id));
      const captions = words[card.key] ?? card.captions;
      return { sessionId: card.sessionId, editId: card.editId, captions, destinationIds };
    })
    .filter((b) => b.destinationIds.length > 0 && b.captions.caption.trim() && b.captions.youtubeTitle.trim());
}

/** The blocking problems of a card, once the creator's own words are taken into account. */
export function blockingIssues(card: ReviewCard, words?: Captions): string[] {
  const c = words ?? card.captions;
  return card.issues
    .filter((i) => i.blocking && !i.destinationId)
    .filter((i) => !(i.kind === 'editorial' && ((i.text === 'No caption yet.' && c.caption.trim()) || (i.text === 'No title yet.' && c.youtubeTitle.trim()))))
    .map((i) => i.text);
}

/** One line per destination of a batch result. */
export function resultLine(r: ApprovalResult): string {
  return `${r.key} → ${r.destinationId || 'nothing chosen'}: ${r.ok ? (r.state ?? 'sent') : 'not sent'}. ${r.detail}`;
}
