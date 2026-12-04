/**
 * Why a cut is not ready to post, kept in two lists (brief 7.2).
 *
 * Technical reasons are faults in the file: captions with no audio under them, a performer who cannot be
 * heard, something left out that could not be cut around. They are found by measuring, and fixing them
 * is the renderer's or the recording's job. Editorial reasons are the reviewer's judgement of the cut as
 * a viewer meets it: whether the premise is understandable, the hook is supported, the exchange is
 * coherent and the ending pays off, plus packaging that says more than the footage shows. Fixing those is
 * a different cut, or no cut at all.
 *
 * Either list being non-empty keeps a cut below the bar: it is still made and shown, for the creator to
 * judge, and autopilot never posts it.
 */

export interface Rejections {
  technical: string[];
  editorial: string[];
}

/** The reviewer's marks, out of ten. `premise` and `coherent` are asked for since 2026-12-04; older picks lack them. */
export interface ReviewMarks {
  hook: number;
  payoff: number;
  clarity: number;
  conflict: number;
  premise?: number;
  coherent?: number;
  note: string;
}

/** Below this, a single criterion is a reason on its own. Matches the essential score in the release gate. */
export const ESSENTIAL = 6;
/** The average a cut needs, as in the release gate. */
export const WORTH_POSTING = 6.5;

/** The reviewer's verdict in plain words, one reason for each thing it found wanting. */
export function editorialReasons(review: ReviewMarks | undefined, post: boolean | undefined): string[] {
  if (!review) return [];
  const out: string[] = [];
  const low = (score: number | undefined) => typeof score === 'number' && (!Number.isFinite(score) || score < ESSENTIAL);
  if (low(review.premise)) out.push(`premise not understandable (${review.premise}/10)`);
  if (low(review.hook)) out.push(`hook not supported (${review.hook}/10)`);
  if (low(review.coherent)) out.push(`exchange not coherent (${review.coherent}/10)`);
  if (low(review.payoff)) out.push(`ending does not pay off (${review.payoff}/10)`);
  if (low(review.clarity)) out.push(`hard to follow (${review.clarity}/10)`);
  const mark = (review.hook + review.payoff + review.clarity + review.conflict) / 4;
  if (!(mark >= WORTH_POSTING)) out.push(`overall ${mark.toFixed(1)}/10, under the ${WORTH_POSTING} bar`);
  if (post !== true) out.push('the reviewer would not post it');
  return out;
}

/** Both lists, with nothing empty left in. */
export function rejections(technical: string[], editorial: string[]): Rejections | undefined {
  const t = [...new Set(technical.filter(Boolean))];
  const e = [...new Set(editorial.filter(Boolean))];
  return t.length || e.length ? { technical: t, editorial: e } : undefined;
}
