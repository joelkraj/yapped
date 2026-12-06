import { env } from '../env.js';
import { think, thinkOutcome } from '../game/think.js';

/**
 * Who picks the cohost's face for each turn of an edit (YAPPED_EDIT_FACES):
 * - blank or `model`: the quick model (Gemini), and when there is no Gemini key or it fails, the model
 *   router's Haiku (game/think.ts). This is how it always worked.
 * - `quick`: the quick model only; with no Gemini key nothing is asked.
 * - `off`: nothing is asked, and every turn takes the rule (smug while the cohost talks, suspicious while
 *   it listens).
 * (The 5 Dec evaluation's edits asked 227 times, all through Haiku for want of a Gemini key: $0.088.)
 * Every call that is made is kept in the spend ledger: Gemini's by noteGeminiCall, the router's by the
 * model service (llm/llm.ts).
 */
export type FacesMode = 'model' | 'quick' | 'off';

export function facesMode(): FacesMode {
  const raw = env('YAPPED_EDIT_FACES')?.toLowerCase();
  if (raw === 'off' || raw === 'rules' || raw === 'none') return 'off';
  if (raw === 'quick' || raw === 'gemini') return 'quick';
  return 'model';
}

/** One question about faces, asked the way YAPPED_EDIT_FACES says: null when nothing is asked or there is no answer. */
export async function askFaces(system: string, user: string, timeoutMs: number, mode: FacesMode = facesMode()): Promise<string | null> {
  if (mode === 'off') return null;
  if (mode === 'quick') {
    const thought = await thinkOutcome(system, user, timeoutMs, { llm: null });
    return thought.kind === 'yes' ? thought.value : null;
  }
  return think(system, user, timeoutMs);
}
