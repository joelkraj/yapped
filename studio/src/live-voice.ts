import type { LiveModelInfo } from '@yapped/shared';

/**
 * The cohost voice a session will open on, or why none can: decided before anything is made. Starting a
 * game with no voice key used to make the recording's project first and only then hear the engine refuse,
 * which left an empty 0-second session behind ("RECORDING INCOMPLETE", walkthrough of 2026-12-05).
 * The voice is the one chosen when it is ready, else the first that is; with none ready the refusal says
 * what the engine would have said, before any project, camera or connection is opened.
 */
export function voiceToStart(models: LiveModelInfo[], wanted: string): { model: string } | { refusal: string } {
  if (!models.length) return { refusal: 'The engine has not said yet which cohost voices are ready, so nothing was started. Try again in a moment.' };
  const chosen = models.find((m) => m.id === wanted && m.ready) ?? models.find((m) => m.ready);
  if (chosen) return { model: chosen.id };
  const info = models.find((m) => m.id === wanted) ?? models[0]!;
  return { refusal: `No cohost voice is ready, so nothing was started or recorded. ${info.label} needs ${info.needs}. Add it to the .env file and restart the engine.` };
}
