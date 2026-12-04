import type { ProgramScene } from '@yapped/shared';
import { env } from '../env.js';
import { createObsControl, type ObsControl } from './obs.js';

/**
 * The engine's one OBS control, made the first time it is asked for, and only with YAPPED_OBS=on: without
 * it the engine never reaches for OBS, and the studio works exactly as it did.
 */

/** The OBS scene for each program scene, in the Yapped scene collection (config/obs). */
export const OBS_SCENES: Record<ProgramScene, string> = {
  challenge: 'Yapped Challenge',
  conversation: 'Yapped Conversation',
  chat: 'Yapped Chat',
  break: 'Yapped Break',
  ending: 'Yapped Ending',
};

let made: ObsControl | null = null;

export function obsOn(): boolean {
  return env('YAPPED_OBS') === 'on';
}

export function engineObs(): ObsControl | null {
  if (!obsOn()) return null;
  if (!made) {
    made = createObsControl();
    made.start();
  }
  return made;
}

/** For the engine's shutdown and for tests. */
export async function closeEngineObs(): Promise<void> {
  const was = made;
  made = null;
  await was?.close();
}
