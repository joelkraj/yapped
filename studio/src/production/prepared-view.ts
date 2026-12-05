import type { PreparedBatch, PreparedChallenge } from '@yapped/shared';

/**
 * The plain logic behind the prepared challenge on the Live screen's Production panel, kept out of the
 * component so it can be tested from engine/test.
 *
 * Everything here is the engine's creator view of a challenge (production/prepared.ts creatorChallenge):
 * for a blind or outline style the items, the hidden category and the order are already gone from it.
 */

export type ShownChallenge = PreparedChallenge & { view: 'full' | 'creator'; styleLabel?: string };
export type ShownBatch = Omit<PreparedBatch, 'challenges'> & { challenges: ShownChallenge[]; view: 'full' | 'creator' };

/** Today's prepared challenge on this deck, if the producer made one, and not one Start would refuse. */
export function challengeForDeck(batch: ShownBatch | null, deckId: string): ShownChallenge | null {
  if (!batch || !deckId) return null;
  return batch.challenges.find((c) => c.deckId === deckId && !c.blocked.length) ?? null;
}

/** The producer's notes as headed lists, leaving out any that are empty in this view. */
export function noteSections(challenge: Pick<PreparedChallenge, 'plan' | 'hooks'>): { title: string; lines: string[] }[] {
  const sections = [
    { title: 'Where you two may split', lines: challenge.plan.conflicts },
    { title: 'Talking points', lines: challenge.plan.talkingPoints },
    { title: 'Callbacks', lines: challenge.plan.callbacks },
    { title: 'Likely clips', lines: challenge.plan.clipBets },
    { title: 'Hooks for the Short', lines: challenge.hooks },
  ];
  return sections.filter((s) => s.lines.length);
}

/** One line on why now, from the challenge's reasons. */
export const whyLine = (challenge: Pick<PreparedChallenge, 'why'>) => challenge.why.map((w) => w.text).join(' ');

/** What Use it sets: the challenge's own preset and its saved brief (which names that preset). */
export const choiceOf = (challenge: Pick<PreparedChallenge, 'preset' | 'briefId'>) => ({ preset: challenge.preset as string, briefId: challenge.briefId });
