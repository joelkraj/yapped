import type { LiveCommand, LiveEvent } from '@yapped/shared';

/**
 * The live session, for the production pieces of the studio (preflight, director strip, controls,
 * show panel). Every event the engine sends is published here as well as to the Live screen, and the
 * session's command line is available while it is open, so each piece can be its own component
 * without threading props through Live.tsx.
 */

type Listener = (event: LiveEvent) => void;
const listeners = new Set<Listener>();
let send: ((command: LiveCommand) => void) | null = null;

/** Hear every event of the live session. Returns the way to stop listening. */
export function onLiveEvent(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Called by live-session.ts for each event the engine sends. */
export function publishLiveEvent(event: LiveEvent): void {
  for (const listener of [...listeners]) {
    try {
      listener(event);
    } catch (err) {
      console.error('[studio] a production listener failed:', err);
    }
  }
}

/** Called by live-session.ts when a session opens (with its command line) and closes (with null). */
export function setLiveCommand(command: ((command: LiveCommand) => void) | null): void {
  send = command;
}

/**
 * The session's command line as the production pieces use it. The emergency mute first stops the
 * cohost's sound the studio has already been sent (it arrives faster than it plays, so seconds of it
 * can be waiting), and reports how much of the reply was actually played; only then is the mute sent.
 * The engine takes that figure for what was heard, not its own guess, for the recording and the
 * cohost's memory.
 */
export function commandLine(send: (command: LiveCommand) => void, stopPlaying: () => void): (command: LiveCommand) => void {
  return (command) => {
    if (command.type === 'cohost-mute' && command.on === true) stopPlaying();
    send(command);
  };
}

/** Send a command to the open live session. False when none is open. */
export function liveCommand(command: LiveCommand): boolean {
  if (!send) return false;
  send(command);
  return true;
}

/** Whether a live session is open now. */
export const liveOpen = () => send !== null;

/**
 * Extra settings for the next live session's address, set by the production pieces (the chosen preset,
 * brief, show and segment). Read once, when a session starts.
 */
const params = new Map<string, string>();
export function setProductionParam(name: string, value: string | null): void {
  if (value === null || value === '') params.delete(name);
  else params.set(name, value);
}
export function productionParams(): Record<string, string> {
  return Object.fromEntries(params);
}
