import type { HealthState } from '@yapped/shared';

/**
 * The one quiet line the live controls show about money (engine/src/budget/budget.ts, retire.ts), outside
 * the folded Diagnostics: without it a cohost retired for its budget just went silent mid-recording and
 * nothing on screen said why. It says what is different and that the recording carries on; the full
 * figures are in its tooltip and in Diagnostics. Nothing to act on, nothing that hurries: null when all
 * is well.
 */
export interface SpendingNote {
  level: 'near' | 'spent';
  text: string;
  /** The engine's full sentence (figures, and which .env key changes it). */
  detail: string;
}

export function spendingNote(health: readonly HealthState[]): SpendingNote | null {
  const spending = health.filter((h) => h.component === 'spending').at(-1);
  const satOut = health.some((h) => h.component === 'voice' && h.state === 'down' && /sitting out/i.test(h.detail));
  if (satOut || spending?.state === 'down') {
    const voice = satOut || /live voice|sitting out/i.test(spending?.detail ?? '');
    return {
      level: 'spent',
      text: voice ? 'The cohost is sitting out: its voice budget is spent. The recording and the game carry on.' : 'A budget is spent. The recording carries on.',
      detail: spending?.detail ?? '',
    };
  }
  if (spending?.state === 'degraded') return { level: 'near', text: 'Near a spending budget.', detail: spending.detail };
  return null;
}
