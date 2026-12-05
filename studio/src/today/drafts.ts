import type { DeckDraftView } from '@yapped/shared';

/**
 * New decks the producer drafted (or that were imported), as Today shows them: read with one GET that
 * writes nothing, decided by Joel's press. Joel's view never has the items or a hidden category: the
 * engine sends the creator view, and these helpers only ever read its title, format, reasons and counts.
 */

export const DRAFTS_PATH = '/api/production/drafts';

export type DraftsAnswer = { kind: 'drafts'; drafts: DeckDraftView[] } | { kind: 'error'; why: string };

const FORMAT_WORD: Record<string, string> = {
  'who-am-i': 'Who Am I',
  'blind-ranking': 'Blind ranking',
  'mystery-draft': 'Mystery draft',
  'blind-auction': 'Auction draft',
  'top-ten': 'Guess the top 10',
  'scale-battle': 'Scale battle',
  'guess-number': 'Guess the number',
};
export const draftFormatWord = (format: string) => FORMAT_WORD[format] ?? format;

const isDraft = (d: unknown): d is DeckDraftView => {
  const x = d as Partial<DeckDraftView> | null;
  return !!x && typeof x.id === 'string' && typeof x.title === 'string' && typeof x.state === 'string';
};

/** Read the answer to GET /api/production/drafts. A draft too broken to show is left out. */
export function readDrafts(status: number, body: unknown): DraftsAnswer {
  const error = (body as { error?: unknown } | null)?.error;
  if (status === 404) return { kind: 'drafts', drafts: [] };
  if (status < 200 || status >= 300) return { kind: 'error', why: typeof error === 'string' && error ? error : `The producer answered ${status}.` };
  const list = (body as { drafts?: unknown } | null)?.drafts;
  if (!Array.isArray(list)) return { kind: 'error', why: 'The new decks could not be read.' };
  // Only the waiting ones, and never anything but the creator's view.
  return { kind: 'drafts', drafts: list.filter(isDraft).filter((d) => d.state === 'draft' || d.state === 'needs-model').map((d) => ({ ...d, deck: undefined, view: 'creator' as const })) };
}

export interface DraftLine {
  id: string;
  title: string;
  /** "Who Am I · 14 cards · written by model x" and the like. */
  detail: string;
  /** The lead reason it was drafted. */
  why?: string;
  /** What stands in the way, or what to know, in plain words. */
  notes: { tone: 'pass' | 'warn' | 'fail'; text: string }[];
  canAccept: boolean;
  needsModel: boolean;
}

const money = (n: number) => `$${n.toFixed(2)}`;

/** A draft as one line on Today. */
export function draftLine(d: DeckDraftView): DraftLine {
  const needsModel = d.state === 'needs-model';
  const count = d.itemCount ? ` · ${d.itemCount} ${d.format === 'who-am-i' ? 'cards' : 'items'}` : '';
  const by = d.madeBy === 'import' ? ` · imported${d.importedFrom?.id ? ` (was ${d.importedFrom.id})` : ''}` : needsModel ? '' : ` · written by ${d.madeBy}`;
  const notes: DraftLine['notes'] = [];
  if (needsModel) notes.push({ tone: 'warn', text: d.estimate ? `Needs the model to write it (est. ${money(d.estimate.usdLow)}–${money(d.estimate.usdHigh)})` : 'Needs the model to write it (cost not known)' });
  const blocks = d.checks.filter((c) => c.severity === 'block');
  const warns = d.checks.filter((c) => c.severity === 'warn');
  for (const c of blocks) notes.push({ tone: 'fail', text: c.message });
  if (!needsModel && !blocks.length) notes.push({ tone: 'pass', text: 'Passes the deck checks' });
  // Name cards are expected for a new deck: said once, plainly.
  if (warns.some((c) => c.code === 'fallback-picture')) notes.push({ tone: 'warn', text: 'Name cards until real pictures are found' });
  const others = warns.filter((c) => c.code !== 'fallback-picture');
  if (others.length) notes.push({ tone: 'warn', text: `${others.length} thing${others.length === 1 ? '' : 's'} worth fixing: ${others.map((c) => c.message).join(' ')}` });
  return { id: d.id, title: d.title, detail: `${draftFormatWord(d.format)}${count}${by}`, ...(d.why[0] ? { why: d.why[0].text } : {}), notes, canAccept: d.canAccept === true && !needsModel, needsModel };
}

/** Joel's press: accept (the deck goes into the decks and a challenge for it into today's plan) or discard (set aside). */
export const draftActionPath = (id: string, action: 'accept' | 'discard') => `${DRAFTS_PATH}/${encodeURIComponent(id)}/${action}`;
