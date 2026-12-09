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
  // Whatever is being reacted to, large, with the camera small beside it.
  react: 'Yapped React',
};

let made: ObsControl | null = null;

/**
 * Where a test points OBS control: a stand-in on a port of its own, or off. Under the test runner OBS
 * control is off unless a test does this, whatever the environment says: .env has the last word on every
 * key it lists (env.ts), so a test setting YAPPED_OBS or OBS_WEBSOCKET_PORT could find them replaced by the
 * creator's own and move his real OBS, or start and stop its recording, in the middle of a recording.
 */
let pinned: { url: string; password: string } | 'off' | null = null;
const underTestRunner = () => !!process.env.NODE_TEST_CONTEXT;

export function pinObsForTests(target: { port: number; password: string } | 'off'): void {
  void closeEngineObs();
  pinned = target === 'off' ? 'off' : { url: `ws://127.0.0.1:${target.port}`, password: target.password };
}

export function obsOn(): boolean {
  if (pinned) return pinned !== 'off';
  if (underTestRunner()) return false;
  return env('YAPPED_OBS') === 'on';
}

export function engineObs(): ObsControl | null {
  if (!obsOn()) return null;
  if (!made) {
    made = createObsControl(pinned && pinned !== 'off' ? pinned : {});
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
