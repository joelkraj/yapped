import type { ApprovalResult, DestinationView, OutboxRow, ReviewCard, ReviewSection, ReviewTarget } from '@yapped/shared';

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

/**
 * Where the words typed on review cards are kept on this device, so a reload or another tab does not
 * blank them. V2: each entry remembers the words the engine had for the card when they were typed.
 */
export const TYPED_WORDS_KEY = 'publishTypedWordsV2';

/** Words typed on a card, with the words the engine had sent it with when they were typed (`base`). */
export interface TypedWords {
  words: Captions;
  base: Captions | null;
}

const isCaptions = (c: unknown): c is Captions => {
  const w = c as Partial<Captions> | null;
  return !!w && typeof w.caption === 'string' && typeof w.youtubeTitle === 'string' && typeof w.youtubeDescription === 'string';
};
const plain = (c: Captions): Captions => ({ caption: c.caption, youtubeTitle: c.youtubeTitle, youtubeDescription: c.youtubeDescription });
const sameWords = (a: Captions | null | undefined, b: Captions | null | undefined) =>
  (!a && !b) || (!!a && !!b && a.caption === b.caption && a.youtubeTitle === b.youtubeTitle && a.youtubeDescription === b.youtubeDescription);

/** The words typed on each card, as kept on this device; anything unreadable (or from V1) is left out. */
export function readTypedWords(raw: string | null): Record<string, TypedWords> {
  let got: unknown;
  try {
    got = JSON.parse(raw ?? '{}');
  } catch {
    return {};
  }
  const out: Record<string, TypedWords> = {};
  if (!got || typeof got !== 'object') return out;
  for (const [key, entry] of Object.entries(got as Record<string, unknown>)) {
    const e = entry as Partial<TypedWords> | null;
    if (e && isCaptions(e.words) && (e.base === null || isCaptions(e.base))) out[key] = { words: plain(e.words), base: e.base ? plain(e.base) : null };
  }
  return out;
}

/** Words just typed on a card whose engine words are `sent`. */
export const typedOn = (words: Captions, sent: Captions | undefined): TypedWords => ({ words, base: sent ? plain(sent) : null });

/**
 * The typed words, while they are still the newest: once the card has been sent with other words (from this
 * tab or another), the engine's words are newer and the typed ones are stale, so they give way.
 */
export function stillTyped(entry: TypedWords | undefined, sent: Captions | undefined): Captions | undefined {
  return entry && sameWords(entry.base, sent ?? null) ? entry.words : undefined;
}

/**
 * The words a card's fields show: those typed for it since it was last sent, else those it was last sent
 * with. A send leaves the fields holding the words it went with (the engine's), so retrying one destination
 * needs no typing; words typed and not sent outlive a reload and a tab change.
 */
export function wordsFor(card: Pick<ReviewCard, 'key' | 'captions'>, typed: Record<string, TypedWords>): Captions {
  return stillTyped(typed[card.key], card.captions) ?? card.captions;
}

/**
 * The typed words worth keeping: a waiting card's, still the newest. A card no longer waiting, or sent
 * since with other words, drops them, so the kept list does not grow without end or go stale. `keep`
 * spares entries that name no card (the Review tab's words on a clip not yet sendable, for its own show).
 */
export function keptTypedWords(typed: Record<string, TypedWords>, waiting: Pick<ReviewCard, 'key' | 'captions'>[], keep: (key: string) => boolean = () => false): Record<string, TypedWords> {
  const cards = new Map(waiting.map((c) => [c.key, c]));
  return Object.fromEntries(
    Object.entries(typed).filter(([key, entry]) => {
      const card = cards.get(key);
      return card ? !!stillTyped(entry, card.captions) : keep(key);
    }),
  );
}

/**
 * What a batch approval (publication authorization) sends: only cards whose cut is editorially approved,
 * with at least one destination chosen, and only destinations that card offers as approvable.
 */
export function batchFrom(cards: ReviewCard[], chosen: Record<string, string[]>, words: Record<string, Captions>) {
  return cards
    .filter((card) => card.editorial?.state === 'approved')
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

/** The review's sections, in the order the tab shows them, with their headings. */
export const SECTIONS: { id: ReviewSection; title: string; empty: string }[] = [
  { id: 'shorts', title: 'Shorts', empty: 'No Shorts waiting.' },
  { id: 'manual', title: 'Hand-cut edits', empty: 'No hand-cut edits waiting.' },
  { id: 'episodes', title: 'Full episodes', empty: 'No full episodes waiting.' },
  { id: 'segments', title: 'Segment videos', empty: 'No segment videos waiting.' },
];

/** The cards of one section. A card from an engine that names no section is a Short. */
export const inSection = (cards: ReviewCard[], section: ReviewSection) => cards.filter((c) => (c.section ?? 'shorts') === section);

/**
 * The two separate counts, the same way Today counts them: cuts waiting for Joel to say they are good
 * (editorial approval), and approved cuts waiting for him to say where and when they go (authorization).
 */
export function reviewCounts(cards: ReviewCard[]) {
  const editorial = cards.filter((c) => c.editorial?.state !== 'approved').length;
  return { total: cards.length, editorial, authorize: cards.length - editorial };
}

/** The words for a card's editorial state. */
export function editorialLabel(card: Pick<ReviewCard, 'editorial'>): string {
  const e = card.editorial ?? { state: 'waiting' };
  if (e.state === 'approved') return 'Cut approved. Choose where and when it goes (nothing is sent until you do).';
  if (e.state === 'stale') return 'You approved an earlier render; this one was made since. Approve this cut to send it.';
  return 'Not approved yet. Approving the cut sends nothing.';
}

const PLATFORM_WORDS: Record<string, string> = { tiktok: 'TikTok', youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook', x: 'X', threads: 'Threads', linkedin: 'LinkedIn', bluesky: 'Bluesky', pinterest: 'Pinterest', reddit: 'Reddit' };

/**
 * A destination id (`<profile>.<platform>`) in plain words: `"Main" on YouTube`, by the profile's name when
 * one of the known profiles has it.
 */
export function destinationWords(id: string, known: { id: string; name: string }[] = []): string {
  const dot = id.lastIndexOf('.');
  const profileId = dot > 0 ? id.slice(0, dot) : id;
  const platform = dot > 0 ? id.slice(dot + 1) : '';
  const name = known.find((k) => k.id === profileId)?.name ?? profileId;
  return platform ? `"${name}" on ${PLATFORM_WORDS[platform] ?? platform}` : `"${name}"`;
}

/**
 * What a destination checkbox says about the account behind it and what it already has. `known` names the
 * profiles (the card's own targets will do). A destination behind the same account as another (Alias's
 * YouTube is Main's) carries that other destination's state: it is said to be Main's, and that this one
 * will not get a second copy, never "already scheduled" as if Alias had scheduled a copy of its own.
 */
export function targetNote(t: Pick<ReviewTarget, 'sameAccountAs' | 'other' | 'profileName' | 'profileId' | 'existing'>, known: { id: string; name: string }[] = []): string {
  const parts: string[] = [];
  if (t.existing && !t.sameAccountAs) parts.push(`already ${t.existing}`);
  if (t.other) parts.push(`through "${t.profileName ?? t.profileId}"`);
  if (t.sameAccountAs) {
    const other = destinationWords(t.sameAccountAs, known);
    // With nothing sent to that account yet, the two boxes are one account: pick one, as the engine says.
    if (!t.existing) parts.push(`the same account as ${other}: choose one of them, it gets one copy`);
    else parts.push(`the same account as ${other}, which ${t.existing === 'published' ? 'already has it' : `is already getting it (${t.existing})`}: this one will not get a second copy`);
  }
  return parts.join(' · ');
}

/**
 * A description with the picture credit lines it lacks added at its end, under "Pictures:" (the same
 * shape as the engine's suggestion, engine/src/publish/credits.ts withCredits).
 */
export function withCredits(description: string, credits: string[]): string {
  const missing = credits.filter((line) => !description.includes(line));
  if (!missing.length) return description;
  const body = description.trimEnd();
  if (body.includes('Pictures:')) return `${body}\n${missing.join('\n')}`;
  return `${body}${body ? '\n\n' : ''}Pictures:\n${missing.join('\n')}`;
}
